import { Injectable } from '@nestjs/common';
import { isApplicationScope, OIDC_SCOPES, parseScopeList } from '../access-token/scopes';
import { type ApplicationSummary, ApplicationsService } from '../applications/applications.service';

/** The RFC 6749 section 4.1.2.1 error codes the authorize endpoint redirects with. */
export type AuthorizeErrorCode =
  | 'invalid_request'
  | 'unauthorized_client'
  | 'access_denied'
  | 'unsupported_response_type'
  | 'invalid_scope'
  | 'server_error';

/** A validated authorization request: everything the code will be bound to, bar the User and Membership. */
export interface AuthorizationRequest {
  readonly application: ApplicationSummary;
  readonly redirectUri: string;
  readonly codeChallenge: string;
  /** Requested Scopes in the order OIDC_SCOPES lists them; always includes openid. */
  readonly scopes: readonly string[];
  readonly state: string | null;
  readonly nonce: string | null;
  /** prompt=consent: show the consent page even if a stored Consent covers the Scopes. */
  readonly forceConsent: boolean;
}

export type AuthorizeOutcome =
  | { readonly kind: 'valid'; readonly request: AuthorizationRequest }
  /** The client or redirect URI can't be trusted: show an error page and never redirect (section 4.1.2.1). */
  | { readonly kind: 'error-page'; readonly description: string }
  /** Any other problem: redirect back to the (verified) redirect URI with error= (section 4.1.2.1). */
  | {
      readonly kind: 'redirect-error';
      readonly redirect: string;
      readonly error: AuthorizeErrorCode;
      readonly application: ApplicationSummary;
    };

/** Long enough for any real state or nonce; anything longer is refused rather than echoed back. */
const MAX_STATE_LENGTH = 500;
/** BASE64URL(SHA-256(verifier)) is always 43 characters (RFC 7636 section 4.2). */
const S256_CHALLENGE = /^[A-Za-z0-9_-]{43}$/;

type Query = Readonly<Record<string, unknown>>;

/**
 * A raw query string as the authorize endpoint would see it: a parameter sent more than once
 * becomes an array, so the validator refuses it exactly as it does on the GET.
 */
export function parseQueryString(raw: string): Query {
  const query: Record<string, string | string[]> = {};
  for (const [name, value] of new URLSearchParams(raw)) {
    // Not a parameter the flow knows, and assigning it would replace the object's prototype.
    if (name === '__proto__') continue;
    const existing = query[name];
    query[name] = existing === undefined ? value : [...(Array.isArray(existing) ? existing : [existing]), value];
  }
  return query;
}

/** Marks a parameter that was sent more than once (RFC 6749 section 3.1 forbids it). */
const REPEATED = Symbol('repeated');

/** A single-valued query parameter; undefined when absent or empty, REPEATED when sent more than once. */
function single(query: Query, name: string): string | undefined | typeof REPEATED {
  const value = query[name];
  if (value === undefined || value === '') return undefined;
  return typeof value === 'string' ? value : REPEATED;
}

/** The redirect URI with error=, error_description= and state= added to its query (section 4.1.2.1). */
export function errorRedirect(redirectUri: string, error: AuthorizeErrorCode, description: string, state: string | null): string {
  const url = new URL(redirectUri);
  url.searchParams.append('error', error);
  url.searchParams.append('error_description', description);
  if (state !== null) url.searchParams.append('state', state);
  return url.toString();
}

/** A problem reported to the Application by redirecting to its verified redirect URI. */
class RedirectableError extends Error {
  constructor(
    readonly error: AuthorizeErrorCode,
    readonly description: string,
  ) {
    super(description);
  }
}

/**
 * Validates an authorization request (RFC 6749 section 4.1.1 with RFC 7636 PKCE and OpenID Connect).
 * The same checks run when the browser first arrives and again on every form post from the hosted
 * pages, so nothing the User approves can differ from what was validated.
 */
@Injectable()
export class AuthorizationRequestValidator {
  constructor(private readonly applications: ApplicationsService) {}

  async validate(query: Query): Promise<AuthorizeOutcome> {
    const clientId = single(query, 'client_id');
    if (clientId === undefined) return { kind: 'error-page', description: 'The request has no client_id.' };
    if (clientId === REPEATED) return { kind: 'error-page', description: 'client_id was sent more than once.' };
    const application = await this.applications.findByClientId(clientId);
    if (!application) return { kind: 'error-page', description: 'No Application has this client_id.' };

    const redirectUri = single(query, 'redirect_uri');
    if (redirectUri === undefined) return { kind: 'error-page', description: 'The request has no redirect_uri.' };
    if (redirectUri === REPEATED || !application.redirectUris.includes(redirectUri)) {
      return { kind: 'error-page', description: `redirect_uri is not one ${application.name} registered.` };
    }

    // From here on, errors go back to the verified redirect URI, with state if it is usable.
    const rawState = single(query, 'state');
    const state = typeof rawState === 'string' && rawState.length <= MAX_STATE_LENGTH ? rawState : null;
    try {
      if (rawState === REPEATED) throw new RedirectableError('invalid_request', 'state was sent more than once');
      if (rawState !== undefined && state === null) throw new RedirectableError('invalid_request', 'state is too long');
      return { kind: 'valid', request: this.checkParameters(query, application, redirectUri, state) };
    } catch (error) {
      if (!(error instanceof RedirectableError)) throw error;
      return {
        kind: 'redirect-error',
        redirect: errorRedirect(redirectUri, error.error, error.description, state),
        error: error.error,
        application,
      };
    }
  }

  private checkParameters(query: Query, application: ApplicationSummary, redirectUri: string, state: string | null): AuthorizationRequest {
    const value = (name: string): string | undefined => {
      const found = single(query, name);
      if (found === REPEATED) throw new RedirectableError('invalid_request', `${name} was sent more than once`);
      return found;
    };

    const responseType = value('response_type');
    if (responseType === undefined) throw new RedirectableError('invalid_request', 'response_type is required');
    if (responseType !== 'code') throw new RedirectableError('unsupported_response_type', 'Only response_type=code is supported');

    const codeChallenge = value('code_challenge');
    if (codeChallenge === undefined) throw new RedirectableError('invalid_request', 'code_challenge is required (PKCE)');
    const method = value('code_challenge_method');
    if (method !== 'S256') throw new RedirectableError('invalid_request', 'code_challenge_method must be S256');
    if (!S256_CHALLENGE.test(codeChallenge)) {
      throw new RedirectableError('invalid_request', 'code_challenge must be a BASE64URL-encoded SHA-256 hash');
    }

    const scopes = this.requestedScopes(value('scope'), application);

    const nonce = value('nonce') ?? null;
    if (nonce !== null && nonce.length > MAX_STATE_LENGTH) throw new RedirectableError('invalid_request', 'nonce is too long');

    // Only prompt=consent is acted on; other prompt values (and max_age) are out of scope and ignored.
    const prompt = value('prompt');
    const forceConsent = prompt !== undefined && prompt.split(' ').includes('consent');

    return { application, redirectUri, codeChallenge, scopes, state, nonce, forceConsent };
  }

  /** The requested Scopes: must include openid, be OIDC Scopes, and be allowed for the Application. */
  private requestedScopes(raw: string | undefined, application: ApplicationSummary): readonly string[] {
    if (raw === undefined) throw new RedirectableError('invalid_scope', 'scope is required and must include openid');
    const requested = parseScopeList(raw);
    if (requested === null) throw new RedirectableError('invalid_scope', 'scope is not a valid space-delimited list');
    if (!requested.includes('openid')) throw new RedirectableError('invalid_scope', 'scope must include openid');
    const applicationScopes = requested.filter(isApplicationScope);
    if (applicationScopes.length > 0) {
      throw new RedirectableError('invalid_scope', `${applicationScopes.join(' ')} can only be requested with the Client Credentials grant`);
    }
    const unknown = requested.filter((scope) => !OIDC_SCOPES.some((known) => known === scope));
    if (unknown.length > 0) throw new RedirectableError('invalid_scope', `Unknown scope ${unknown.join(' ')}`.slice(0, 200));
    const notAllowed = requested.filter((scope) => !application.allowedScopes.includes(scope));
    if (notAllowed.length > 0) {
      throw new RedirectableError('invalid_scope', `${application.name} may not request ${notAllowed.join(' ')}`);
    }
    return OIDC_SCOPES.filter((scope) => requested.includes(scope));
  }
}
