import { type CanActivate, type ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request } from 'express';
import { requestOrigin, toOrigin } from '../applications/cookie-origin.guard';
import type { Env } from '../config/env';

/**
 * The Origin check for the hosted OAuth pages' form posts: stricter than CookieOriginGuard, it
 * trusts only Sentinel's own origin (APP_URL). Those posts approve Consents and return codes, and
 * only Sentinel's own page makes them, so an Application's allowed origin (trusted for its direct
 * login) must not be able to approve on the User's behalf, for itself or for another Application.
 */
@Injectable()
export class SentinelOriginGuard implements CanActivate {
  private readonly ownOrigin: string | null;

  constructor(config: ConfigService<Env, true>) {
    this.ownOrigin = toOrigin(config.get('APP_URL', { infer: true }));
  }

  canActivate(context: ExecutionContext): boolean {
    const origin = requestOrigin(context.switchToHttp().getRequest<Request>());
    if (origin !== null && origin === this.ownOrigin) return true;
    throw new ForbiddenException('Cross-site request refused');
  }
}
