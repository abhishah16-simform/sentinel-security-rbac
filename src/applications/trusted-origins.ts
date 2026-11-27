import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env';
import { ApplicationsService } from './applications.service';

/**
 * The browser origins Sentinel trusts: its own (APP_URL), the CORS_ALLOWED_ORIGINS entries, and
 * every registered Application's allowed origins. The one list behind both CORS and the
 * cookie-endpoint Origin check, so the two never disagree.
 */
@Injectable()
export class TrustedOrigins {
  private readonly configured: ReadonlySet<string>;

  constructor(
    private readonly applications: ApplicationsService,
    config: ConfigService<Env, true>,
  ) {
    this.configured = new Set([config.get('APP_URL', { infer: true }), ...config.get('CORS_ALLOWED_ORIGINS', { infer: true })]);
  }

  /** origin must already be normalized (scheme://host[:port], as URL.origin gives it). */
  async isTrusted(origin: string): Promise<boolean> {
    return this.configured.has(origin) || this.applications.isAllowedOrigin(origin);
  }
}
