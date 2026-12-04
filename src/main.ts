import { Logger, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import { JWKS_PATH } from './access-token/jwks.controller';
import { toOrigin } from './applications/cookie-origin.guard';
import { TrustedOrigins } from './applications/trusted-origins';
import { AppModule } from './app.module';
import { DISCOVERY_PATH } from './authorization-server/discovery.controller';
import { AllExceptionsFilter } from './common/all-exceptions.filter';
import { bodyParseErrorHandler } from './common/body-parse-errors';
import { rejectPrototypeKeys } from './common/json-body';
import { REQUEST_ID_HEADER, requestIdMiddleware } from './common/request-context';
import { RequestLogger } from './common/request-logger';
import type { Env } from './config/env';

const ONE_YEAR_SECONDS = 365 * 24 * 60 * 60;

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { logger: new RequestLogger() });
  const config = app.get(ConfigService<Env, true>);
  const production = config.get('PRODUCTION', { infer: true });

  // Behind the TLS proxy in production, so req.ip and req.secure describe the client.
  app.set('trust proxy', config.get('TRUST_PROXY', { infer: true }));
  // First, so every later log line and error body can carry the request ID.
  app.use(requestIdMiddleware);
  app.use(
    helmet({
      contentSecurityPolicy: {
        // No 'unsafe-inline' scripts: every page loads its scripts from files.
        directives: {
          frameAncestors: ["'none'"],
          upgradeInsecureRequests: production ? [] : null,
        },
      },
      xFrameOptions: { action: 'deny' },
      // HSTS only in production: locally the app runs on plain HTTP.
      strictTransportSecurity: production ? { maxAge: ONE_YEAR_SECONDS, includeSubDomains: true } : false,
    }),
  );

  app.setGlobalPrefix('v1', { exclude: [JWKS_PATH, DISCOVERY_PATH] });
  app.useBodyParser('json', { reviver: rejectPrototypeKeys });
  app.useBodyParser('urlencoded', { extended: true });
  app.use(bodyParseErrorHandler);
  app.use(cookieParser());
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true }));
  app.useGlobalFilters(new AllExceptionsFilter());
  // Applications log Users in by calling the API directly from their own origin, so CORS allows
  // exactly the origins the cookie endpoints' Origin check trusts.
  const trustedOrigins = app.get(TrustedOrigins);
  app.enableCors({
    origin: (origin, allow) => {
      const normalized = origin === undefined ? null : toOrigin(origin);
      if (normalized === null) return allow(null, false);
      trustedOrigins.isTrusted(normalized).then(
        (trusted) => allow(null, trusted),
        (error: unknown) => allow(error instanceof Error ? error : new Error(String(error))),
      );
    },
    credentials: true,
    // Retry-After and the rate limit headers aren't CORS-safelisted, so browser callers need them exposed.
    exposedHeaders: [REQUEST_ID_HEADER, 'Retry-After', 'X-RateLimit-Limit', 'X-RateLimit-Remaining', 'X-RateLimit-Reset'],
  });
  app.enableShutdownHooks();

  const port = config.get('PORT', { infer: true });
  await app.listen(port);
  Logger.log(`Sentinel listening on http://localhost:${port}`, 'Bootstrap');
}

bootstrap().catch((error: unknown) => {
  Logger.error(error instanceof Error ? error.message : String(error), 'Bootstrap');
  process.exit(1);
});
