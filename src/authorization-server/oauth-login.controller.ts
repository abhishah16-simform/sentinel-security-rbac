import { Body, Controller, Header, HttpCode, HttpStatus, Post, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { RateLimit } from '../rate-limiting/rate-limit.decorator';
import { readRefreshCookie } from '../sessions/refresh-cookie';
import { AuthorizationStepDto } from './dto/authorization-step.dto';
import { type AuthorizationStep, OAuthLoginService } from './oauth-login.service';
import { SentinelOriginGuard } from './sentinel-origin.guard';

/**
 * The form posts of Sentinel's hosted OAuth pages. They use the refresh cookie as the session, so
 * they live under its path (/v1/auth/refresh). Only Sentinel's own page may post them (Origin).
 */
@Controller('auth/refresh/oauth')
@RateLimit('console')
@UseGuards(SentinelOriginGuard)
export class OAuthLoginController {
  constructor(private readonly login: OAuthLoginService) {}

  /**
   * The next step of an authorization request: the Tenant picker; with tenantId, the consent page
   * (skipped when a stored Consent covers the Scopes, unless prompt=consent); with a decision as
   * well, approving stores the Consent and denying redirects with access_denied. Once consented, a
   * redirect step carrying the authorization code. 401 when the User must log in first; 400 for a
   * request that names an unknown client or redirect URI; a redirect step for any other invalid request.
   */
  @Post('authorize')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  next(@Req() req: Request, @Body() body: AuthorizationStepDto): Promise<AuthorizationStep> {
    return this.login.step(readRefreshCookie(req), body.request, body.tenantId, body.decision);
  }
}
