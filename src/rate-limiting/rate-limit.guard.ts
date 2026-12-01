import {
  type ExecutionContext,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import {
  InjectThrottlerOptions,
  ThrottlerGuard,
  type ThrottlerLimitDetail,
  type ThrottlerModuleOptions,
} from '@nestjs/throttler';
import type { Request } from 'express';
import { bearerToken } from '../access-token/access-token.guard';
import { AccessTokenService } from '../access-token/access-token.service';
import { ApplicationsService } from '../applications/applications.service';
import { authenticateClient } from '../applications/client-credentials.guard';
import { RateLimitCounters } from './rate-limit-counters';
import { rateLimitCategoryOf } from './rate-limit.decorator';

/**
 * The global rate limiter. It runs before the routes' own guards, so it identifies the caller
 * itself: the client IP for auth endpoints, the Application for Application endpoints and the User
 * for the console. A caller it can't identify (bad credentials) is counted by IP in that category,
 * so a flood of failed attempts is limited too. The route's own guard still decides access.
 */
@Injectable()
export class RateLimitGuard extends ThrottlerGuard {
  private readonly rateLimitLogger = new Logger('RateLimit');

  constructor(
    @InjectThrottlerOptions() options: ThrottlerModuleOptions,
    // Explicit: without it Nest reuses ThrottlerGuard's own token here and injects the in-memory storage.
    @Inject(RateLimitCounters) counters: RateLimitCounters,
    reflector: Reflector,
    private readonly accessTokens: AccessTokenService,
    private readonly applications: ApplicationsService,
  ) {
    super(options, counters, reflector);
  }

  protected override async getTracker(req: Record<string, unknown>, context?: ExecutionContext): Promise<string> {
    if (context === undefined) throw new Error('RateLimitGuard needs the execution context');
    const request = context.switchToHttp().getRequest<Request>();
    const category = rateLimitCategoryOf(context);
    if (category === 'application') {
      const authenticated = await authenticateClient(request, this.applications, this.accessTokens);
      if (authenticated) return `app:${authenticated.application.id}`;
    } else if (category === 'console') {
      const userId = await this.userIdOf(request);
      if (userId !== undefined) return `user:${userId}`;
    }
    return `ip:${await super.getTracker(req)}`;
  }

  /** One counter per category and caller, shared by every route in the category. */
  protected override generateKey(context: ExecutionContext, tracker: string): string {
    return `${rateLimitCategoryOf(context)}:${tracker}`;
  }

  /** Logged once per window, not audited, so a flood can't fill the Audit Log or the log. */
  protected override throwThrottlingException(
    context: ExecutionContext,
    detail: ThrottlerLimitDetail,
  ): Promise<void> {
    if (detail.totalHits === detail.limit + 1) {
      this.rateLimitLogger.warn(
        `Rate limit reached for ${detail.key} (${detail.limit} per ${detail.ttl / 1000}s); refusing until the window ends`,
      );
    }
    return Promise.reject(new HttpException('Too many requests', HttpStatus.TOO_MANY_REQUESTS));
  }

  private async userIdOf(req: Request): Promise<string | undefined> {
    const token = bearerToken(req);
    if (token === undefined) return undefined;
    try {
      return (await this.accessTokens.verify(token)).sub;
    } catch (error: unknown) {
      if (error instanceof UnauthorizedException) return undefined;
      throw error;
    }
  }
}
