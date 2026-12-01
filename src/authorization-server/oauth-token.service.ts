import { Injectable } from '@nestjs/common';
import { ACCESS_TOKEN_TTL_SECONDS, AccessTokenService } from '../access-token/access-token.service';
import { isApplicationScope, parseScopeList } from '../access-token/scopes';
import { type ApplicationSummary, ApplicationsService } from '../applications/applications.service';
import type { ClientCredentials } from '../applications/client-credentials.guard';
import { AuditLog, type AuditPayload } from '../audit/audit-log.service';
import { OAuthError } from './oauth-error';

/** A token request as received: its parsed body, whether it was form-urlencoded, and HTTP Basic credentials. */
export interface TokenRequest {
  readonly body: unknown;
  readonly form: boolean;
  readonly basic: ClientCredentials | null;
}

type Params = Readonly<Record<string, string>>;

/** The RFC 6749 section 5.1 success body. Client Credentials tokens never come with a refresh token. */
export interface TokenResponse {
  readonly access_token: string;
  readonly token_type: 'Bearer';
  readonly expires_in: number;
  readonly scope: string;
}

/** Longer than any client ID or grant type Sentinel knows; the Audit Log keeps no more of either. */
const MAX_LOGGED_LENGTH = 100;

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

function logged(value: string | undefined): string | null {
  return value === undefined ? null : value.slice(0, MAX_LOGGED_LENGTH);
}

/** Where a refusal had got to: the client it named, and the Application once it is known. */
interface Attempt {
  grantType?: string;
  clientId?: string;
  application?: ApplicationSummary;
}

/**
 * The token endpoint. Today it serves the Client Credentials grant: a confidential Application
 * authenticates with HTTP Basic and gets a 10-minute token for itself, limited to the Application
 * Scopes it is allowed. Every issue and every refusal is written to the platform chain of the
 * Audit Log; the endpoint is rate limited per client IP, which bounds the refusals.
 */
@Injectable()
export class OAuthTokenService {
  constructor(
    private readonly applications: ApplicationsService,
    private readonly accessTokens: AccessTokenService,
    private readonly audit: AuditLog,
  ) {}

  async token(request: TokenRequest): Promise<TokenResponse> {
    const attempt: Attempt = {};
    try {
      const params = formParameters(request);
      const grantType = params.grant_type;
      attempt.grantType = grantType;
      if (grantType === undefined) throw new OAuthError('invalid_request', 'grant_type is required');
      if (grantType !== 'client_credentials') {
        throw new OAuthError('unsupported_grant_type', `The ${grantType} grant is not supported`);
      }
      const application = await this.authenticate(params, request.basic, attempt);
      const scopes = this.grantedScopes(application, params.scope);
      const issued = await this.accessTokens.issueClientToken(application.clientId, scopes);
      await this.record(application, 'oauth.token_issued', {
        grantType,
        scope: scopes.join(' '),
        jti: issued.jti,
      });
      return { access_token: issued.token, token_type: 'Bearer', expires_in: ACCESS_TOKEN_TTL_SECONDS, scope: scopes.join(' ') };
    } catch (error: unknown) {
      if (error instanceof OAuthError) {
        await this.record(attempt.application, 'oauth.token_refused', {
          grantType: logged(attempt.grantType),
          error: error.code,
          clientId: logged(attempt.clientId),
        });
      }
      throw error;
    }
  }

  /**
   * The confidential Application the request authenticates as. A public client may name itself
   * with client_id but has no secret, so it can't use this grant.
   */
  private async authenticate(params: Params, basic: ClientCredentials | null, attempt: Attempt): Promise<ApplicationSummary> {
    if (params.client_secret !== undefined) {
      throw new OAuthError('invalid_client', 'Send the client ID and secret with HTTP Basic authentication');
    }
    const clientId = basic?.clientId ?? params.client_id;
    if (clientId === undefined) throw new OAuthError('invalid_client', 'Client authentication is required');
    attempt.clientId = clientId;
    if (params.client_id !== undefined && params.client_id !== clientId) {
      throw new OAuthError('invalid_request', 'client_id does not match the authenticated client');
    }

    const named = await this.applications.findByClientId(clientId);
    if (named === null) throw new OAuthError('invalid_client', 'Invalid client credentials');
    attempt.application = named;
    if (named.clientType === 'public') {
      throw new OAuthError('unauthorized_client', 'A public client cannot use the client_credentials grant');
    }
    if (!basic) throw new OAuthError('invalid_client', 'Client authentication is required');
    const application = await this.applications.verifyClient(clientId, basic.clientSecret);
    if (application === null) throw new OAuthError('invalid_client', 'Invalid client credentials');
    return application;
  }

  /**
   * The requested Scopes, each of which must be an Application Scope the Application is allowed. With
   * no scope parameter, every Application Scope it is allowed.
   */
  private grantedScopes(application: ApplicationSummary, raw: string | undefined): readonly string[] {
    const allowed = application.allowedScopes.filter(isApplicationScope);
    if (raw === undefined) {
      if (allowed.length === 0) throw new OAuthError('invalid_scope', 'The Application is not allowed any Scope for this grant');
      return allowed;
    }
    const requested = parseScopeList(raw);
    if (requested === null) throw new OAuthError('invalid_scope', 'scope must be a space-separated list of Scopes');
    const refused = requested.filter((scope) => !allowed.some((entry) => entry === scope));
    if (refused.length > 0) {
      throw new OAuthError('invalid_scope', `Scope not allowed for this Application and grant: ${refused.join(' ').slice(0, MAX_LOGGED_LENGTH)}`);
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
