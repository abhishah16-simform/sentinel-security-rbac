import { type ExecutionContext, SetMetadata } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { RateLimitCategory } from '../config/env';

const RATE_LIMIT_CATEGORY = 'sentinel:rate-limit-category';

const reflector = new Reflector();

/**
 * Which limit a controller or route counts against. Unmarked routes are the console API ('console').
 * Health, the JWKS and the discovery document use @SkipThrottle() instead.
 */
export const RateLimit = (category: RateLimitCategory): MethodDecorator & ClassDecorator =>
  SetMetadata(RATE_LIMIT_CATEGORY, category);

export function rateLimitCategoryOf(context: ExecutionContext): RateLimitCategory {
  const category = reflector.getAllAndOverride<RateLimitCategory | undefined>(RATE_LIMIT_CATEGORY, [
    context.getHandler(),
    context.getClass(),
  ]);
  return category ?? 'console';
}
