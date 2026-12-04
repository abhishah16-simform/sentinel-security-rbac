import { randomUUID } from 'node:crypto';
import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { errors, jwtVerify, SignJWT, type JWTHeaderParameters, type JWTPayload } from 'jose';
import type { Env } from '../config/env';
import { ACCESS_TOKEN_ALGORITHM, SigningKey } from './signing-key';

export const ACCESS_TOKEN_TTL_SECONDS = 10 * 60;

/** The verified contents of a User's access token. */
export interface AccessTokenClaims {
  /** User ID */
  readonly sub: string;
  /** Active Tenant ID; absent until a Tenant is chosen */
  readonly tid?: string;
  /** Membership ID in the Active Tenant; absent until a Tenant is chosen */
  readonly mid?: string;
  /** Platform Admin flag */
  readonly pa: boolean;
  readonly jti: string;
  readonly iat: number;
  readonly exp: number;
}

export type AccessTokenSubject = Pick<AccessTokenClaims, 'sub' | 'tid' | 'mid' | 'pa'>;

/** The verified contents of an Application token: the Application's own, from the Client Credentials grant. */
export interface ApplicationTokenClaims {
  /** The Application's client ID */
  readonly sub: string;
  readonly scopes: readonly string[];
  readonly jti: string;
  readonly iat: number;
  readonly exp: number;
}

/** A newly issued Application token. */
export interface IssuedApplicationToken {
  readonly token: string;
  readonly jti: string;
}

/** A User's access token for an Application, from the Authorization Code flow. */
export interface ApplicationUserTokenSubject {
  /** User ID */
  readonly sub: string;
  readonly tid: string;
  readonly mid: string;
  /** The Application's client ID: the token's aud. */
  readonly clientId: string;
  readonly scopes: readonly string[];
}

/** The verified contents of a User's access token for an Application (Authorization Code flow). */
export interface ApplicationUserTokenClaims {
  /** User ID */
  readonly sub: string;
  /** The Application's client ID: the token's aud. */
  readonly clientId: string;
  readonly tid: string;
  readonly mid: string;
  readonly scopes: readonly string[];
  readonly jti: string;
  readonly iat: number;
  readonly exp: number;
}

/** The OpenID Connect claims about a User that Scopes release (email with email, name with profile). */
export interface OidcUserClaims {
  readonly email?: string;
  readonly email_verified?: boolean;
  readonly name?: string;
}

/** An OpenID Connect ID token's contents, bar iss, iat and exp. */
export interface IdTokenSubject {
  /** User ID */
  readonly sub: string;
  /** The Application's client ID: the token's aud. */
  readonly clientId: string;
  readonly authTime: Date;
  readonly nonce: string | null;
  readonly amr: readonly string[];
  /** The claims the granted Scopes release. */
  readonly userClaims: OidcUserClaims;
}

/**
 * RFC 9068's media type for access tokens issued to an Application. An ID token has the same aud
 * and sub, so only this header tells the two apart: verify() demands it for every audience but
 * Sentinel's own, so an ID token can never pass as an access token.
 */
const APPLICATION_ACCESS_TOKEN_TYPE = 'at+jwt';

interface SignOptions {
  readonly subject: string;
  readonly audience: string;
  readonly jti?: string;
  readonly typ?: string;
}

const MALFORMED = 'Malformed access token';
const INVALID = 'Invalid or expired access token';

/** The Scopes in a token's space-delimited scope claim. */
function scopesOf(scope: string): readonly string[] {
  return scope.split(' ').filter((entry) => entry !== '');
}

function optionalStringClaim(payload: JWTPayload, name: string): string | undefined {
  const value = payload[name];
  if (value === undefined) return undefined;
  if (typeof value !== 'string') throw new UnauthorizedException(MALFORMED);
  return value;
}

function toClaims(payload: JWTPayload): AccessTokenClaims {
  const { sub, jti, iat, exp } = payload;
  // Tokens for an Application carry no Platform Admin flag: they never reach Sentinel's own API.
  const pa = payload.pa ?? false;
  // A Client Credentials token has no User: it never stands in for one.
  if (payload.client_id !== undefined) throw new UnauthorizedException('An access token for a User is required');
  if (
    typeof sub !== 'string' ||
    typeof jti !== 'string' ||
    typeof iat !== 'number' ||
    typeof exp !== 'number' ||
    typeof pa !== 'boolean'
  ) {
    throw new UnauthorizedException(MALFORMED);
  }
  return { sub, jti, iat, exp, pa, tid: optionalStringClaim(payload, 'tid'), mid: optionalStringClaim(payload, 'mid') };
}

function toApplicationUserClaims(payload: JWTPayload, issuer: string): ApplicationUserTokenClaims {
  const { sub, aud, jti, iat, exp, scope, tid, mid } = payload;
  if (
    typeof sub !== 'string' ||
    typeof aud !== 'string' ||
    aud === issuer ||
    payload.client_id !== undefined ||
    typeof tid !== 'string' ||
    typeof mid !== 'string' ||
    typeof jti !== 'string' ||
    typeof iat !== 'number' ||
    typeof exp !== 'number' ||
    typeof scope !== 'string'
  ) {
    throw new UnauthorizedException('An access token issued to an Application for a User is required');
  }
  return { sub, clientId: aud, tid, mid, jti, iat, exp, scopes: scopesOf(scope) };
}

function toApplicationClaims(payload: JWTPayload): ApplicationTokenClaims {
  const { sub, jti, iat, exp, scope } = payload;
  if (
    typeof sub !== 'string' ||
    payload.client_id !== sub ||
    typeof jti !== 'string' ||
    typeof iat !== 'number' ||
    typeof exp !== 'number' ||
    typeof scope !== 'string'
  ) {
    throw new UnauthorizedException('An Application access token is required');
  }
  return { sub, jti, iat, exp, scopes: scopesOf(scope) };
}

/**
 * Issues and verifies Sentinel's short-lived RS256 access tokens. Every token names Sentinel as its
 * issuer (iss, the public URL) and says who it is for (aud). Tokens for Sentinel's own console and API
 * have aud set to that same URL; verify() refuses any other audience unless the caller names it, so a
 * token issued to an Application can't be replayed against Sentinel.
 */
@Injectable()
export class AccessTokenService {
  /** Sentinel's issuer identifier, and the audience of its own tokens. */
  readonly issuer: string;

  constructor(
    private readonly signingKey: SigningKey,
    config: ConfigService<Env, true>,
  ) {
    this.issuer = config.get('APP_URL', { infer: true });
  }

  /** A User's access token for Sentinel's console and API. */
  issue(subject: AccessTokenSubject): Promise<string> {
    const claims: JWTPayload = { pa: subject.pa };
    if (subject.tid !== undefined) claims.tid = subject.tid;
    if (subject.mid !== undefined) claims.mid = subject.mid;
    return this.sign(claims, { subject: subject.sub, audience: this.issuer, jti: randomUUID() });
  }

  /** An Application's own token (Client Credentials): no User, no Tenant and no Membership. */
  async issueApplicationToken(clientId: string, scopes: readonly string[]): Promise<IssuedApplicationToken> {
    const jti = randomUUID();
    const token = await this.sign({ client_id: clientId, scope: scopes.join(' ') }, { subject: clientId, audience: this.issuer, jti });
    return { token, jti };
  }

  /**
   * A User's access token for an Application (Authorization Code flow): aud is the client ID, so
   * Sentinel's own API refuses it, and it names the Membership the User chose. No Platform Admin flag.
   */
  async issueUserTokenForApplication(subject: ApplicationUserTokenSubject): Promise<IssuedApplicationToken> {
    const jti = randomUUID();
    const claims: JWTPayload = { scope: subject.scopes.join(' '), tid: subject.tid, mid: subject.mid };
    const token = await this.sign(claims, { subject: subject.sub, audience: subject.clientId, jti, typ: APPLICATION_ACCESS_TOKEN_TYPE });
    return { token, jti };
  }

  /**
   * An OpenID Connect ID token (Core section 2): proof for the Application of who logged in, when and
   * how. It has no jti and is never accepted as an access token.
   */
  issueIdToken(subject: IdTokenSubject): Promise<string> {
    const claims: JWTPayload = { auth_time: Math.floor(subject.authTime.getTime() / 1000), amr: [...subject.amr] };
    if (subject.nonce !== null) claims.nonce = subject.nonce;
    Object.assign(claims, subject.userClaims);
    return this.sign(claims, { subject: subject.sub, audience: subject.clientId });
  }

  /**
   * The claims of a User's access token whose audience is one of `audiences` (by default only
   * Sentinel itself). Throws 401 for anything else, including an Application's own token.
   */
  async verify(token: string, audiences: readonly string[] = [this.issuer]): Promise<AccessTokenClaims> {
    const { payload, protectedHeader } = await this.verified(token, audiences);
    if (payload.aud !== this.issuer && protectedHeader.typ !== APPLICATION_ACCESS_TOKEN_TYPE) throw new UnauthorizedException(INVALID);
    return toClaims(payload);
  }

  /** The claims of an Application's own token (Client Credentials). Throws 401 for anything else. */
  async verifyApplicationToken(token: string): Promise<ApplicationTokenClaims> {
    return toApplicationClaims((await this.verified(token, [this.issuer])).payload);
  }

  /**
   * The claims of a User's access token issued to an Application (aud is its client ID, typ at+jwt).
   * Throws 401 for anything else: Sentinel's own tokens, Client Credentials tokens and ID tokens.
   */
  async verifyApplicationUserToken(token: string): Promise<ApplicationUserTokenClaims> {
    const { payload, protectedHeader } = await this.verified(token, null);
    if (protectedHeader.typ !== APPLICATION_ACCESS_TOKEN_TYPE) throw new UnauthorizedException(INVALID);
    return toApplicationUserClaims(payload, this.issuer);
  }

  private async sign(claims: JWTPayload, options: SignOptions): Promise<string> {
    const jwt = new SignJWT(claims)
      .setProtectedHeader({ alg: ACCESS_TOKEN_ALGORITHM, typ: options.typ ?? 'JWT', kid: await this.signingKey.keyId() })
      .setIssuer(this.issuer)
      .setAudience(options.audience)
      .setSubject(options.subject)
      .setIssuedAt()
      .setExpirationTime(`${ACCESS_TOKEN_TTL_SECONDS}s`);
    if (options.jti !== undefined) jwt.setJti(options.jti);
    return jwt.sign(this.signingKey.privateKey);
  }

  private async verified(
    token: string,
    /** The audiences accepted, or null when the caller checks aud itself. */
    audiences: readonly string[] | null,
  ): Promise<{ readonly payload: JWTPayload; readonly protectedHeader: JWTHeaderParameters }> {
    const keys = await this.signingKey.verificationKeys();
    try {
      const { payload, protectedHeader } = await jwtVerify(token, keys, {
        algorithms: [ACCESS_TOKEN_ALGORITHM],
        issuer: this.issuer,
        ...(audiences === null ? {} : { audience: [...audiences] }),
      });
      return { payload, protectedHeader };
    } catch (error: unknown) {
      if (error instanceof errors.JOSEError) throw new UnauthorizedException(INVALID);
      throw error;
    }
  }
}
