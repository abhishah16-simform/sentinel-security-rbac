import { randomUUID } from 'node:crypto';
import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { errors, jwtVerify, SignJWT, type JWTPayload } from 'jose';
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

const MALFORMED = 'Malformed access token';
const INVALID = 'Invalid or expired access token';

function optionalStringClaim(payload: JWTPayload, name: string): string | undefined {
  const value = payload[name];
  if (value === undefined) return undefined;
  if (typeof value !== 'string') throw new UnauthorizedException(MALFORMED);
  return value;
}

function toClaims(payload: JWTPayload): AccessTokenClaims {
  const { sub, jti, iat, exp, pa } = payload;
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
  return { sub, jti, iat, exp, scopes: scope.split(' ').filter((entry) => entry !== '') };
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
    return this.sign(claims, subject.sub, randomUUID());
  }

  /** An Application's own token (Client Credentials): no User, no Tenant and no Membership. */
  async issueApplicationToken(clientId: string, scopes: readonly string[]): Promise<IssuedApplicationToken> {
    const jti = randomUUID();
    const token = await this.sign({ client_id: clientId, scope: scopes.join(' ') }, clientId, jti);
    return { token, jti };
  }

  /**
   * The claims of a User's access token whose audience is one of `audiences` (by default only
   * Sentinel itself). Throws 401 for anything else, including an Application's own token.
   */
  async verify(token: string, audiences: readonly string[] = [this.issuer]): Promise<AccessTokenClaims> {
    return toClaims(await this.verifiedPayload(token, audiences));
  }

  /** The claims of an Application's own token (Client Credentials). Throws 401 for anything else. */
  async verifyApplicationToken(token: string): Promise<ApplicationTokenClaims> {
    return toApplicationClaims(await this.verifiedPayload(token, [this.issuer]));
  }

  private async sign(claims: JWTPayload, subject: string, jti: string): Promise<string> {
    return new SignJWT(claims)
      .setProtectedHeader({ alg: ACCESS_TOKEN_ALGORITHM, typ: 'JWT', kid: await this.signingKey.keyId() })
      .setIssuer(this.issuer)
      .setAudience(this.issuer)
      .setSubject(subject)
      .setJti(jti)
      .setIssuedAt()
      .setExpirationTime(`${ACCESS_TOKEN_TTL_SECONDS}s`)
      .sign(this.signingKey.privateKey);
  }

  private async verifiedPayload(token: string, audiences: readonly string[]): Promise<JWTPayload> {
    try {
      const { payload } = await jwtVerify(token, this.signingKey.publicKey, {
        algorithms: [ACCESS_TOKEN_ALGORITHM],
        issuer: this.issuer,
        audience: [...audiences],
      });
      return payload;
    } catch (error: unknown) {
      if (error instanceof errors.JOSEError) throw new UnauthorizedException(INVALID);
      throw error;
    }
  }
}
