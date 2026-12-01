import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { ServeStaticModule } from '@nestjs/serve-static';
import { join } from 'node:path';
import { AccessCheckModule } from './access-check/access-check.module';
import { AccessReviewsModule } from './access-reviews/access-reviews.module';
import { AccessRulesModule } from './access-rules/access-rules.module';
import { ApplicationsModule } from './applications/applications.module';
import { AuditConsoleModule } from './audit/audit-console.module';
import { AuthorizationServerModule } from './authorization-server/authorization-server.module';
import { validateEnv } from './config/env';
import { HealthModule } from './health/health.module';
import { IdentityModule } from './identity/identity.module';
import { PrismaModule } from './prisma/prisma.module';
import { RateLimitingModule } from './rate-limiting/rate-limiting.module';
import { RegisteredResourcesModule } from './registered-resources/registered-resources.module';
import { SchedulerModule } from './scheduler/scheduler.module';
import { SecurityAlertsModule } from './security-alerts/security-alerts.module';
import { SessionsModule } from './sessions/sessions.module';
import { TenancyModule } from './tenancy/tenancy.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, validate: validateEnv }),
    ServeStaticModule.forRoot({
      rootPath: join(__dirname, '..', 'public'),
      exclude: ['/v1/{*path}', '/.well-known/{*path}'],
    }),
    PrismaModule,
    RateLimitingModule,
    AccessCheckModule,
    AccessReviewsModule,
    AccessRulesModule,
    ApplicationsModule,
    AuditConsoleModule,
    AuthorizationServerModule,
    HealthModule,
    IdentityModule,
    RegisteredResourcesModule,
    SchedulerModule,
    SecurityAlertsModule,
    SessionsModule,
    TenancyModule,
  ],
})
export class AppModule {}
