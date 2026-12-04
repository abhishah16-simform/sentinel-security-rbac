import {
  Controller,
  ForbiddenException,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  Res,
  UnauthorizedException,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { bearerToken } from '../access-token/access-token.guard';
import { AccessTokenService } from '../access-token/access-token.service';
import { RateLimit } from '../rate-limiting/rate-limit.decorator';
import { type UserinfoResponse, UserinfoService } from './userinfo.service';

const REALM = 'realm="sentinel"';

/**
 * The OpenID Connect userinfo endpoint (Core section 5.3). Takes only a User's access token issued to
 * an Application through the Authorization Code flow, carrying the openid Scope, and answers with sub
 * plus the claims its Scopes allow. Refusals follow RFC 6750 section 3: 401 invalid_token (or a bare
 * challenge when no token was sent) and 403 insufficient_scope, each with a WWW-Authenticate header.
 * Counted in the application rate limit category (by IP, since the caller presents no client credentials).
 */
@Controller('oauth')
@RateLimit('application')
export class UserinfoController {
  constructor(
    private readonly accessTokens: AccessTokenService,
    private readonly userinfoService: UserinfoService,
  ) {}

  @Get('userinfo')
  @Header('Cache-Control', 'no-store')
  getUserinfo(@Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<UserinfoResponse> {
    return this.answer(req, res);
  }

  /** Core section 5.3.1: userinfo must also accept POST. The token still comes in the header only. */
  @Post('userinfo')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  postUserinfo(@Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<UserinfoResponse> {
    return this.answer(req, res);
  }

  private async answer(req: Request, res: Response): Promise<UserinfoResponse> {
    const token = bearerToken(req);
    if (token === undefined) {
      res.setHeader('WWW-Authenticate', `Bearer ${REALM}`);
      throw new UnauthorizedException('Missing bearer access token');
    }
    try {
      const claims = await this.accessTokens.verifyApplicationUserToken(token);
      if (!claims.scopes.includes('openid')) {
        res.setHeader('WWW-Authenticate', `Bearer ${REALM}, error="insufficient_scope", scope="openid"`);
        throw new ForbiddenException('The access token needs the openid Scope');
      }
      return await this.userinfoService.userinfo(claims);
    } catch (error: unknown) {
      if (error instanceof UnauthorizedException) res.setHeader('WWW-Authenticate', `Bearer ${REALM}, error="invalid_token"`);
      throw error;
    }
  }
}
