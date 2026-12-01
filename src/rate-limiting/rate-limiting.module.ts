import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerModule, type ThrottlerModuleOptions } from '@nestjs/throttler';
import { AccessTokenModule } from '../access-token/access-token.module';
import { ApplicationsModule } from '../applications/applications.module';
import type { Env } from '../config/env';
import { RateLimitCounters } from './rate-limit-counters';
import { rateLimitCategoryOf } from './rate-limit.decorator';
import { RateLimitGuard } from './rate-limit.guard';

/**
 * Rate limits on every route, counted in Postgres. Each route's category (@RateLimit) picks its
 * limit and window from configuration. RateLimitGuard is given RateLimitCounters as its storage,
 * and the Scheduler uses it to delete ended windows.
 */
@Module({
  imports: [
    ThrottlerModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>): ThrottlerModuleOptions => {
        const limits = config.get('RATE_LIMITS', { infer: true });
        return {
          throttlers: [
            {
              name: 'default',
              limit: (context) => limits[rateLimitCategoryOf(context)].limit,
              ttl: (context) => limits[rateLimitCategoryOf(context)].windowSeconds * 1000,
            },
          ],
        };
      },
    }),
    AccessTokenModule,
    ApplicationsModule,
  ],
  providers: [RateLimitCounters, { provide: APP_GUARD, useClass: RateLimitGuard }],
  exports: [RateLimitCounters],
})
export class RateLimitingModule {}
