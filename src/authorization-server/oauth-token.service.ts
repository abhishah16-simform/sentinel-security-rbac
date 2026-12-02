import { Injectable } from '@nestjs/common';
import { ACCESS_TOKEN_TTL_SECONDS, AccessTokenService } from '../access-token/access-token.service';
import { isApplicationScope, parseScopeList } from '../access-token/scopes';
import { type ApplicationSummary, ApplicationsService } from '../applications/applications.service';
import { type ClientCredentials, INVALID_CLIENT } from '../applications/client-credentials.guard';
import { AuditLog, type AuditPayload } from '../audit/audit-log.service';
import { IdentityService } from '../identity/identity.service';
import { ScopedPrisma } from '../prisma/scoped-prisma';
import { type IssuedRefreshToken, RefreshTokenService } from '../sessions/refresh-token.service';
import { isApplicationEnabledIn } from './application-enabled';
import { AuthorizationCodeService } from './authorization-codes.service';
import { OAuthError, type RefusedClient } from './oauth-error';

/** A token request as received: its parsed body, whether it was form-urlencoded, and HTTP Basic credentials. */
export interface TokenRequest {
  readonly body: unknown;
  readonly form: boolean;
  readonly basic: ClientCredentials | null;
}

type Params = Readonly<Record<string, string>>;

/**
 * The RFC 6749 section 5.1 success body. id_token comes with the authorization_code grant (OpenID
 * Connect), refresh_token with offline_access; Client Credentials tokens have neither.
 */
export interface TokenResponse {
  readonly access_token: string;
  readonly token_type: 'Bearer';
  readonly expires_in: number;
  readonly scope: string;
  readonly id_token?: string;
  readonly refresh_token?: string;
}

/** Longer than any client ID or grant type Sentinel knows; the Audit Log keeps no more of either. */
const MAX_LOGGED_LENGTH = 100;

/** RFC 7636 section 4.1: 43 to 128 unreserved characters. */
const CODE_VERIFIER = /^[A-Za-z0-9._~-]{43,128}$/;

const INVALID_REFRESH_TOKEN = 'The refresh token is invalid, expired or revoked';

/** What a User's tokens for an Application carry, and the extras that come with them. */
interface UserTokenGrant {
  readonly grantType: 'authorization_code' | 'refresh_token';
  readonly userId: string;
  readonly tenantId: string;
  readonly membershipId: string;
  readonly scopes: readonly string[];
  /** For an ID token (authorization_code only). */
  readonly identity: { readonly authTime: Date; readonly amr: readonly string[]; readonly nonce: string | null } | null;
  readonly refreshToken: IssuedRefreshToken | null;
}

/**
 * The form parameters of a token request. RFC 6749 sends them form-urlencoded, each at most once;
 * a parameter sent without a value counts as omitted.
 */
function formParameters(request: TokenRequest): Params {
  const { body } = request;
  if (!request.form || typeof body !== 'object' || body === null) {
    throw new OAuthError('invalid_request', 'Send the parameters as application/x-www-form-urlencoded');
  }
  const params: Record<string, string> = {};
  for (const [name, value] of Object.entries(body)) {
    if (typeof value !== 'string') {
      throw new OAuthError('invalid_request', `${name.slice(0, 50)} must be sent once, as a plain value`);
    }
    if (value !== '') params[name] = value;
  }
  return params;
}

function required(params: Params, name: string, client: RefusedClient): string {
  const value = params[name];
  if (value === undefined) throw new OAuthError('invalid_request', `${name} is required`, client);
  return value;
}

function logged(value: string | undefined): string | null {
  return value === undefined ? null : value.slice(0, MAX_LOGGED_LENGTH);
}

/**
 * The token endpoint, for three grants. Client Credentials: a confidential Application gets a
 * 10-minute token for itself, limited to its Application Scopes. Authorization Code (with PKCE): an
 * Application exchanges a code for a User's access token (aud = its client ID), an ID token and, with
 * offline_access, a refresh token. Refresh Token: that refresh token is rotated in its chain.
 * Confidential clients authenticate with HTTP Basic; public clients send only client_id. Every refusal
 * is written to the platform chain of the Audit Log; the endpoint is rate limited per client IP.
 */
@Injectable()
export class OAuthTokenService {
  constructor(
    private readonly applications: ApplicationsService,
    private readonly accessTokens: AccessTokenService,
    private readonly codes: AuthorizationCodeService,
    private readonly refreshTokens: RefreshTokenService,
    private readonly identity: IdentityService,
    private readonly scoped: ScopedPrisma,
    private readonly audit: AuditLog,
  ) {}

  async token(request: TokenRequest): Promise<TokenResponse> {
    let grantType: string | undefined;
    try {
      const params = formParameters(request);
      grantType = params.grant_type;
      switch (grantType) {
        case undefined:
          throw new OAuthError('invalid_request', 'grant_type is required');
        case 'client_credentials':
          return await this.clientCredentials(params, request.basic);
        case 'authorization_code':
          return await this.authorizationCode(params, request.basic);
        case 'refresh_token':
          return await this.refreshToken(params, request.basic);
        default:
          throw new OAuthError('unsupported_grant_type', `The ${grantType} grant is not supported`);
      }
    } catch (error: unknown) {
      if (error instanceof OAuthError) {
        await this.record(error.client.application, 'oauth.token_refused', {
          grantType: logged(grantType),
          error: error.code,
          clientId: logged(error.client.clientId),
        });
      }
      throw error;
    }
  }

  private async clientCredentials(params: Params, basic: ClientCredentials | null): Promise<TokenResponse> {
    const application = await this.authenticate(params, basic);
    if (application.clientType === 'public') {
      throw new OAuthError('unauthorized_client', 'A public client cannot use the client_credentials grant', {
        clientId: application.clientId,
        application,
      });
    }
    const scopes = this.grantedScopes(application, params.scope);
    const issued = await this.accessTokens.issueApplicationToken(application.clientId, scopes);
    await this.record(application, 'oauth.token_issued', { grantType: 'client_credentials', scope: scopes.join(' '), jti: issued.jti });
    return { access_token: issued.token, token_type: 'Bearer', expires_in: ACCESS_TOKEN_TTL_SECONDS, scope: scopes.join(' ') };
  }

  /** RFC 6749 section 4.1.3 with the RFC 7636 code_verifier. */
  private async authorizationCode(params: Params, basic: ClientCredentials | null): Promise<TokenResponse> {
    const application = await this.authenticate(params, basic);
    const client = { clientId: application.clientId, application };
    const code = required(params, 'code', client);
    const redirectUri = required(params, 'redirect_uri', client);
    const codeVerifier = required(params, 'code_verifier', client);
    if (!CODE_VERIFIER.test(codeVerifier)) {
      throw new OAuthError('invalid_request', 'code_verifier must be 43 to 128 unreserved characters', client);
    }

    const outcome = await this.codes.redeem(application, { code, redirectUri, codeVerifier });
    if (outcome.kind === 'refused') throw new OAuthError('invalid_grant', outcome.description, client);
    const redeemed = outcome.code;
    return this.issueUserTokens(application, {
      grantType: 'authorization_code',
      userId: redeemed.userId,
      tenantId: redeemed.tenantId,
      membershipId: redeemed.membershipId,
      scopes: redeemed.scopes,
      identity: { authTime: redeemed.authTime, amr: redeemed.amr, nonce: redeemed.nonce },
      refreshToken: redeemed.refreshToken,
    });
  }

  /**
   * RFC 6749 section 6: rotates a refresh token from the Application's own chain. A narrower scope
   * may be asked for; the chain keeps what was granted. Refused once the Tenant is suspended, the
   * Membership has ended or the Tenant no longer uses the Application: the User must authorize again.
   */
  private async refreshToken(params: Params, basic: ClientCredentials | null): Promise<TokenResponse> {
    const application = await this.authenticate(params, basic);
    const client = { clientId: application.clientId, application };
    const token = required(params, 'refresh_token', client);
    const requested = params.scope === undefined ? null : parseScopeList(params.scope);
    if (requested === null && params.scope !== undefined) {
      throw new OAuthError('invalid_scope', 'scope must be a space-separated list of Scopes', client);
    }

    // The narrower scope is checked before the token is used, so a refused request leaves it usable.
    const result = await this.refreshTokens.rotate(token, { applicationId: application.id, scopes: requested ?? undefined });
    if (result.kind === 'scope-not-granted') {
      throw new OAuthError('invalid_scope', `Not granted: ${result.notGranted.join(' ').slice(0, MAX_LOGGED_LENGTH)}`, client);
    }
    if (result.kind !== 'rotated') throw new OAuthError('invalid_grant', INVALID_REFRESH_TOKEN, client);
    const { activeTenant } = result;
    const enabled =
      activeTenant !== null &&
      (await this.scoped.inTenant(activeTenant.tenantId, (tx) => isApplicationEnabledIn(tx, activeTenant.tenantId, application.id)));
    if (!activeTenant || !enabled) {
      throw new OAuthError('invalid_grant', 'The Tenant is suspended, no longer uses this Application, or the Membership has ended', client);
    }
    const scopes = requested ?? result.scopes;
    return this.issueUserTokens(application, {
      grantType: 'refresh_token',
      userId: result.userId,
      tenantId: activeTenant.tenantId,
      membershipId: activeTenant.membershipId,
      scopes,
      identity: null,
      refreshToken: result.next,
    });
  }

  /** A User's tokens for the Application, recorded in the Membership's Tenant chain. */
  private async issueUserTokens(application: ApplicationSummary, grant: UserTokenGrant): Promise<TokenResponse> {
    const access = await this.accessTokens.issueUserTokenForApplication({
      sub: grant.userId,
      tid: grant.tenantId,
      mid: grant.membershipId,
      clientId: application.clientId,
      scopes: grant.scopes,
    });
    const idToken = grant.identity === null ? undefined : await this.idToken(application, grant, grant.identity);
    await this.audit.record({
      tenantId: grant.tenantId,
      eventType: 'oauth.user_tokens_issued',
      actorUserId: grant.userId,
      target: { type: 'application', id: application.id },
      applicationId: application.id,
      payload: {
        grantType: grant.grantType,
        membershipId: grant.membershipId,
        scope: grant.scopes.join(' '),
        jti: access.jti,
        refreshToken: grant.refreshToken !== null,
      },
    });
    return {
      access_token: access.token,
      token_type: 'Bearer',
      expires_in: ACCESS_TOKEN_TTL_SECONDS,
      scope: grant.scopes.join(' '),
      ...(idToken === undefined ? {} : { id_token: idToken }),
      ...(grant.refreshToken === null ? {} : { refresh_token: grant.refreshToken.token }),
    };
  }

  /** The ID token, with email and name only when those Scopes were granted. */
  private async idToken(
    application: ApplicationSummary,
    grant: UserTokenGrant,
    identity: NonNullable<UserTokenGrant['identity']>,
  ): Promise<string> {
    const profile = await this.identity.getProfile(grant.userId);
    return this.accessTokens.issueIdToken({
      sub: grant.userId,
      clientId: application.clientId,
      authTime: identity.authTime,
      nonce: identity.nonce,
      amr: identity.amr,
      email: grant.scopes.includes('email') ? { email: profile.email, verified: profile.emailVerified } : undefined,
      name: grant.scopes.includes('profile') ? `${profile.firstName} ${profile.lastName}`.trim() : undefined,
    });
  }

  /**
   * The Application the request comes from. A confidential client authenticates with HTTP Basic
   * (client_secret_basic); a public client has no secret and names itself with client_id alone.
   */
  private async authenticate(params: Params, basic: ClientCredentials | null): Promise<ApplicationSummary> {
    if (params.client_secret !== undefined) {
      throw new OAuthError('invalid_client', 'Send the client ID and secret with HTTP Basic authentication');
    }
    const clientId = basic?.clientId ?? params.client_id;
    if (clientId === undefined) throw new OAuthError('invalid_client', 'Client authentication is required');
    if (params.client_id !== undefined && params.client_id !== clientId) {
      throw new OAuthError('invalid_request', 'client_id does not match the authenticated client', { clientId });
    }

    const named = await this.applications.findByClientId(clientId);
    if (named === null) throw new OAuthError('invalid_client', INVALID_CLIENT, { clientId });
    const client = { clientId, application: named };
    if (named.clientType === 'public') {
      if (basic) throw new OAuthError('invalid_client', 'A public client has no secret: send only client_id', client);
      return named;
    }
    if (!basic) throw new OAuthError('invalid_client', 'Client authentication is required', client);
    const application = await this.applications.verifyClient(clientId, basic.clientSecret);
    if (application === null) throw new OAuthError('invalid_client', INVALID_CLIENT, client);
    return application;
  }

  /**
   * The requested Scopes, each of which must be an Application Scope the Application is allowed. With
   * no scope parameter, every Application Scope it is allowed.
   */
  private grantedScopes(application: ApplicationSummary, raw: string | undefined): readonly string[] {
    const allowed = application.allowedScopes.filter(isApplicationScope);
    const client = { clientId: application.clientId, application };
    if (raw === undefined) {
      if (allowed.length === 0) throw new OAuthError('invalid_scope', 'The Application is not allowed any Scope for this grant', client);
      return allowed;
    }
    const requested = parseScopeList(raw);
    if (requested === null) throw new OAuthError('invalid_scope', 'scope must be a space-separated list of Scopes', client);
    const refused = requested.filter((scope) => !allowed.some((entry) => entry === scope));
    if (refused.length > 0) {
      throw new OAuthError('invalid_scope', `Scope not allowed for this Application and grant: ${refused.join(' ').slice(0, MAX_LOGGED_LENGTH)}`, client);
    }
    return requested;
  }

  /** Platform chain, no actor (an Application isn't a User), naming the Application once it is known. */
  private record(application: ApplicationSummary | undefined, eventType: 'oauth.token_issued' | 'oauth.token_refused', payload: AuditPayload): Promise<void> {
    return this.audit.record({
      tenantId: null,
      eventType,
      actorUserId: null,
      target: application ? { type: 'application', id: application.id } : undefined,
      applicationId: application?.id,
      payload,
    });
  }
}
