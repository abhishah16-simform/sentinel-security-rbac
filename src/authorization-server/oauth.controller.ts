import { Controller, Header, HttpCode, HttpStatus, Post, Req, UseFilters } from '@nestjs/common';
import type { Request } from 'express';
import { basicCredentials } from '../applications/client-credentials.guard';
import { RateLimit } from '../rate-limiting/rate-limit.decorator';
import { OAuthErrorFilter } from './oauth-error';
import { OAuthTokenService, type TokenRequest, type TokenResponse } from './oauth-token.service';

/** Sentinel as an OAuth 2.0 authorization server. Called by Applications, not the console. */
@Controller('oauth')
@UseFilters(OAuthErrorFilter)
export class OAuthController {
  constructor(private readonly tokens: OAuthTokenService) {}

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
