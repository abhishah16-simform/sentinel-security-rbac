import { type CanActivate, type ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request } from 'express';
import type { Env } from '../config/env';
import { ApplicationsService } from './applications.service';

const CROSS_SITE = 'Cross-site request refused';

/** The origin a browser says the request came from: Origin, else the origin of Referer; null if neither. */
function requestOrigin(req: Request): string | null {
  const origin = req.get('Origin');
  if (origin !== undefined) return origin === 'null' ? null : origin;
  const referer = req.get('Referer');
  if (referer === undefined) return null;
  try {
    return new URL(referer).origin;
  } catch {
    return null;
  }
}

function normalized(origin: string): string | null {
  try {
    return new URL(origin).origin;
  } catch {
    return null;
  }
}

/**
 * CSRF defence, on top of SameSite, for endpoints that act on a cookie: the request's Origin (or
 * Referer) must be Sentinel's own origin, a CORS_ALLOWED_ORIGINS entry, or a registered
 * Application's allowed origin. Requests with neither header are refused too, because a browser
 * always sends one on the POST, PUT and DELETE requests these endpoints take.
 */
@Injectable()
export class CookieOriginGuard implements CanActivate {
  private readonly ownOrigins: ReadonlySet<string>;

  constructor(
    private readonly applications: ApplicationsService,
    config: ConfigService<Env, true>,
  ) {
    this.ownOrigins = new Set([config.get('APP_URL', { infer: true }), ...config.get('CORS_ALLOWED_ORIGINS', { infer: true })]);
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const raw = requestOrigin(context.switchToHttp().getRequest<Request>());
    const origin = raw === null ? null : normalized(raw);
    if (origin === null) throw new ForbiddenException(CROSS_SITE);
    if (this.ownOrigins.has(origin) || (await this.applications.isAllowedOrigin(origin))) return true;
    throw new ForbiddenException(CROSS_SITE);
  }
}
