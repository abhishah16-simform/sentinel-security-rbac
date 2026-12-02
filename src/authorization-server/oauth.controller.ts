import { Controller, Get, Header, HttpCode, HttpStatus, Post, Req, Res, UseFilters } from '@nestjs/common';
import type { Request, Response } from 'express';
import { basicCredentials } from '../applications/client-credentials.guard';
import { RateLimit } from '../rate-limiting/rate-limit.decorator';
import { AuthorizationRequestValidator } from './authorization-request';
import { authorizeErrorPage } from './authorize-error-page';
import { OAuthErrorFilter } from './oauth-error';
import { OAuthTokenService, type TokenRequest, type TokenResponse } from './oauth-token.service';

/** Sentinel as an OAuth 2.0 authorization server. Called by Applications, not the console. */
@Controller('oauth')
@UseFilters(OAuthErrorFilter)
export class OAuthController {
  constructor(
    private readonly tokens: OAuthTokenService,
    private readonly authorizationRequests: AuthorizationRequestValidator,
  ) {}

  /**
   * The authorization endpoint (response_type=code with S256 PKCE). A valid request continues on
   * Sentinel's hosted login page, which posts the same parameters back once the User has logged in,
   * picked a Tenant and consented. An unknown client or redirect URI gets an error page (400) and is
   * never redirected; any other error redirects to the redirect URI with error= (RFC 6749 4.1.2.1).
   * Reads no cookie, so it needs no Origin check: the hosted page's form posts do.
   */
  @Get('authorize')
  @RateLimit('auth')
  async authorize(@Req() req: Request, @Res() res: Response): Promise<void> {
    const outcome = await this.authorizationRequests.validate(req.query);
    res.setHeader('Cache-Control', 'no-store');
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
}
