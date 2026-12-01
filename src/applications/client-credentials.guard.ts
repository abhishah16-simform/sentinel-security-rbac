import {
  CanActivate,
  createParamDecorator,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request, Response } from 'express';
import { bearerToken } from '../access-token/access-token.guard';
import { AccessTokenService, type ApplicationTokenClaims } from '../access-token/access-token.service';
import type { ApplicationScope } from '../access-token/scopes';
import { type ApplicationSummary, ApplicationsService } from './applications.service';

interface ClientRequest extends Request {
  application?: ApplicationSummary;
}

export interface ClientCredentials {
  readonly clientId: string;
  readonly clientSecret: string;
}

/**
 * How a request proved which Application sent it: its client ID and secret over HTTP Basic, which
 * allow everything as before, or a Client Credentials token, which allows only the Scopes it carries
 * that the Application is still allowed.
 */
export type ClientAuthentication =
  | { readonly method: 'basic'; readonly application: ApplicationSummary }
  | { readonly method: 'bearer'; readonly application: ApplicationSummary; readonly scopes: readonly string[] };

export const INVALID_CLIENT = 'Invalid client credentials';

/** The HTTP Basic challenge sent with every refusal of client credentials. */
export const BASIC_CHALLENGE = 'Basic realm="sentinel", charset="UTF-8"';

/** Longer than any client ID or secret Sentinel issues; anything bigger isn't worth hashing. */
const MAX_CREDENTIAL_LENGTH = 256;

/**
 * The Scope a Client Credentials token needs for a controller or route. Without it, only HTTP Basic
 * client credentials are accepted.
 */
export const RequiredScope = Reflector.createDecorator<ApplicationScope>();

/**
 * The client ID and secret from an Authorization: Basic header. Both are form-urlencoded before
 * base64, as RFC 6749 section 2.3.1 describes; Sentinel's own IDs and secrets never need it.
 */
export function basicCredentials(req: Request): ClientCredentials | null {
  const [scheme, encoded] = (req.headers.authorization ?? '').split(' ');
  if (scheme?.toLowerCase() !== 'basic' || !encoded || encoded.length > 2 * MAX_CREDENTIAL_LENGTH) return null;
  const decoded = Buffer.from(encoded, 'base64').toString('utf8');
  const colon = decoded.indexOf(':');
  if (colon <= 0) return null;
  try {
    const clientId = decodeURIComponent(decoded.slice(0, colon).replace(/\+/g, ' '));
    const clientSecret = decodeURIComponent(decoded.slice(colon + 1).replace(/\+/g, ' '));
    return clientSecret ? { clientId, clientSecret } : null;
  } catch {
    return null;
  }
}

/** Each request's authentication, so the rate limiter and this guard look the client up only once. */
const authenticatedClients = new WeakMap<Request, Promise<ClientAuthentication | null>>();

async function authenticateBearer(
  token: string,
  applications: ApplicationsService,
  accessTokens: AccessTokenService,
): Promise<ClientAuthentication | null> {
  let claims: ApplicationTokenClaims;
  try {
    claims = await accessTokens.verifyApplicationToken(token);
  } catch (error: unknown) {
    if (error instanceof UnauthorizedException) return null;
    throw error;
  }
  const application = await applications.findByClientId(claims.sub);
  // Rotating the secret (or removing it) ends every token issued before, as a leaked secret's would be.
  // iat has whole seconds only, so a token from the second of the rotation itself still counts as new.
  const secretIssuedAt = application?.secretIssuedAt;
  if (!application || application.clientType !== 'confidential' || !secretIssuedAt) return null;
  if (claims.iat < Math.floor(secretIssuedAt.getTime() / 1000)) return null;
  const scopes = claims.scopes.filter((scope) => application.allowedScopes.includes(scope));
  return { method: 'bearer', application, scopes };
}

/**
 * The Application that sent the request, from its client ID and secret over HTTP Basic or its
 * Client Credentials token as a Bearer token, or null when neither is present and valid. Verified
 * at most once per request.
 */
export function authenticateClient(
  req: Request,
  applications: ApplicationsService,
  accessTokens: AccessTokenService,
): Promise<ClientAuthentication | null> {
  let authenticated = authenticatedClients.get(req);
  if (authenticated === undefined) {
    const token = bearerToken(req);
    const credentials = basicCredentials(req);
    if (token !== undefined) {
      authenticated = authenticateBearer(token, applications, accessTokens);
    } else if (credentials) {
      authenticated = applications
        .verifyClient(credentials.clientId, credentials.clientSecret)
        .then((application) => (application ? { method: 'basic', application } : null));
    } else {
      authenticated = Promise.resolve(null);
    }
    authenticatedClients.set(req, authenticated);
  }
  return authenticated;
}

/**
 * Requires the calling Application's client ID and secret over HTTP Basic or, on routes marked
 * @RequiredScope(), a Client Credentials token carrying that Scope. Refuses with 401 and
 * WWW-Authenticate challenges, or 403 insufficient_scope for a valid token without the Scope.
 */
@Injectable()
export class ClientCredentialsGuard implements CanActivate {
  constructor(
    private readonly applications: ApplicationsService,
    private readonly accessTokens: AccessTokenService,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const http = context.switchToHttp();
    const req = http.getRequest<ClientRequest>();
    const res = http.getResponse<Response>();
    const scope = this.reflector.getAllAndOverride(RequiredScope, [context.getHandler(), context.getClass()]);
    const bearer = scope !== undefined && bearerToken(req) !== undefined;
    const authenticated = await authenticateClient(req, this.applications, this.accessTokens);

    if (!authenticated || (authenticated.method === 'bearer' && scope === undefined)) {
      const challenges = [BASIC_CHALLENGE];
      if (scope !== undefined) {
        challenges.push(`Bearer realm="sentinel"${bearer ? ', error="invalid_token"' : ''}, scope="${scope}"`);
      }
      res.setHeader('WWW-Authenticate', challenges);
      throw new UnauthorizedException(bearer ? 'Invalid or expired Application access token' : INVALID_CLIENT);
    }
    if (authenticated.method === 'bearer' && (scope === undefined || !authenticated.scopes.includes(scope))) {
      res.setHeader('WWW-Authenticate', `Bearer realm="sentinel", error="insufficient_scope", scope="${scope}"`);
      throw new ForbiddenException(`The Application access token needs the ${scope} Scope`);
    }
    req.application = authenticated.application;
    return true;
  }
}

/** The Application that authenticated the request. Use only behind ClientCredentialsGuard. */
export const CurrentApplication = createParamDecorator((_data: unknown, context: ExecutionContext): ApplicationSummary => {
  const application = context.switchToHttp().getRequest<ClientRequest>().application;
  if (!application) throw new UnauthorizedException(INVALID_CLIENT);
  return application;
});
