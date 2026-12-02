import { Controller, Get, Header, HttpCode, HttpStatus, Post, Req, Res, UseFilters } from '@nestjs/common';
import type { Request, Response } from 'express';
import { basicCredentials } from '../applications/client-credentials.guard';
import { AuditLog } from '../audit/audit-log.service';
import { RateLimit } from '../rate-limiting/rate-limit.decorator';
import { type AuthorizeOutcome, AuthorizationRequestValidator } from './authorization-request';
import { authorizeErrorPage } from './authorize-error-page';
import { OAuthErrorFilter } from './oauth-error';
import { OAuthTokenService, type TokenRequest, type TokenResponse } from './oauth-token.service';

/** Longer than any client ID Sentinel issues; the Audit Log keeps no more of an unknown one. */
const MAX_LOGGED_LENGTH = 100;

/** Sentinel as an OAuth 2.0 authorization server. Called by Applications, not the console. */
@Controller('oauth')
@UseFilters(OAuthErrorFilter)
export class OAuthController {
  constructor(
    private readonly tokens: OAuthTokenService,
    private readonly authorizationRequests: AuthorizationRequestValidator,
    private readonly audit: AuditLog,
  ) {}

  /**
   * The authorization endpoint (response_type=code with S256 PKCE). A valid request continues on
   * Sentinel's hosted login page, which posts the same parameters back once the User has logged in,
   * picked a Tenant and consented. An unknown client or redirect URI gets an error page (400) and is
   * never redirected; any other error redirects to the redirect URI with error= (RFC 6749 4.1.2.1).
   * Reads no cookie, so it needs no Origin check: the hosted page's form posts do. Refusals are
   * recorded in the platform chain (oauth.authorize_refused); the endpoint is rate limited per IP.
   */
  @Get('authorize')
  @RateLimit('auth')
  async authorize(@Req() req: Request, @Res() res: Response): Promise<void> {
    const outcome = await this.authorizationRequests.validate(req.query);
    res.setHeader('Cache-Control', 'no-store');
    if (outcome.kind !== 'valid') await this.recordRefusal(req, outcome);
    switch (outcome.kind) {
      case 'error-page':
        res.status(HttpStatus.BAD_REQUEST).type('html').send(authorizeErrorPage(outcome.description));
        return;
      case 'redirect-error':
        res.redirect(HttpStatus.FOUND, outcome.redirect);
        return;
      case 'valid': {
        const query = req.originalUrl.indexOf('?') === -1 ? '' : req.originalUrl.slice(req.originalUrl.indexOf('?'));
        res.redirect(HttpStatus.FOUND, `/oauth-authorize.html${query}`);
        return;
      }
    }
  }

  /**
   * The token endpoint (grant_type=client_credentials, client_secret_basic). 200 with the token;
   * 400 or 401 with { error, error_description } as RFC 6749 section 5.2 describes.
   */
  @Post('token')
  @HttpCode(HttpStatus.OK)
  @RateLimit('auth')
  @Header('Cache-Control', 'no-store')
  @Header('Pragma', 'no-cache')
  token(@Req() req: Request): Promise<TokenResponse> {
    const request: TokenRequest = {
      body: req.body,
      form: typeof req.is('application/x-www-form-urlencoded') === 'string',
      basic: basicCredentials(req),
    };
    return this.tokens.token(request);
  }

  private recordRefusal(req: Request, outcome: Exclude<AuthorizeOutcome, { readonly kind: 'valid' }>): Promise<void> {
    const clientId = req.query.client_id;
    const application = outcome.kind === 'redirect-error' ? outcome.application : undefined;
    return this.audit.record({
      tenantId: null,
      eventType: 'oauth.authorize_refused',
      actorUserId: null,
      target: application ? { type: 'application', id: application.id } : undefined,
      applicationId: application?.id,
      payload: {
        // Unknown clients are logged too, cut short: the value came straight from the query string.
        clientId: typeof clientId === 'string' ? clientId.slice(0, MAX_LOGGED_LENGTH) : null,
        error: outcome.kind === 'redirect-error' ? outcome.error : 'invalid_client_or_redirect_uri',
      },
    });
  }
}
