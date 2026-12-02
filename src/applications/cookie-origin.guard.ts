import { type CanActivate, type ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import type { Request } from 'express';
import { TrustedOrigins } from './trusted-origins';

/** The origin of a URL or Origin header value (scheme://host[:port]), or null if it isn't one. */
export function toOrigin(value: string): string | null {
  try {
    return new URL(value).origin;
  } catch {
    return null;
  }
}

/** The origin a browser says the request came from: Origin, else Referer's; null if neither ("null" counts as neither). */
export function requestOrigin(req: Request): string | null {
  const header = req.get('Origin') ?? req.get('Referer');
  return header === undefined ? null : toOrigin(header);
}

/**
 * CSRF defence, on top of SameSite, for endpoints that act on a cookie: the request's Origin (or
 * Referer) must be a TrustedOrigins origin. Requests with neither header are refused too, because a
 * browser always sends one on the POST, PUT and DELETE requests these endpoints take.
 */
@Injectable()
export class CookieOriginGuard implements CanActivate {
  constructor(private readonly origins: TrustedOrigins) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const origin = requestOrigin(context.switchToHttp().getRequest<Request>());
    if (origin !== null && (await this.origins.isTrusted(origin))) return true;
    throw new ForbiddenException('Cross-site request refused');
  }
}
