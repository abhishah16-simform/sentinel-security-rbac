import { Logger, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import { JWKS_PATH } from './access-token/jwks.controller';
import { AppModule } from './app.module';
import { AllExceptionsFilter } from './common/all-exceptions.filter';
import { bodyParseErrorHandler } from './common/body-parse-errors';
import { rejectPrototypeKeys } from './common/json-body';
import { REQUEST_ID_HEADER, requestIdMiddleware } from './common/request-context';
import { RequestLogger } from './common/request-logger';
import { type Env, isProduction } from './config/env';

const ONE_YEAR_SECONDS = 365 * 24 * 60 * 60;

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { logger: new RequestLogger() });
  const config = app.get(ConfigService<Env, true>);
  const production = isProduction({ NODE_ENV: config.get('NODE_ENV', { infer: true }) });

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

  app.setGlobalPrefix('v1', { exclude: [JWKS_PATH] });
  app.useBodyParser('json', { reviver: rejectPrototypeKeys });
  app.useBodyParser('urlencoded', { extended: true });
  app.use(bodyParseErrorHandler);
  app.use(cookieParser());
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true }));
  app.useGlobalFilters(new AllExceptionsFilter());
  // Applications log Users in by calling the API directly from their own origin. A fixed list from
  // config for now; ticket 07 replaces it with each registered Application's allowed origins.
  app.enableCors({
    origin: [...config.get('CORS_ALLOWED_ORIGINS', { infer: true })],
    credentials: true,
    exposedHeaders: [REQUEST_ID_HEADER],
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
