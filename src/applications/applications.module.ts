import { Module } from '@nestjs/common';
import { AccessTokenModule } from '../access-token/access-token.module';
import { AuditModule } from '../audit/audit.module';
import { ApplicationsController } from './applications.controller';
import { ApplicationsService } from './applications.service';
import { ClientCredentialsGuard } from './client-credentials.guard';
import { CookieOriginGuard } from './cookie-origin.guard';
import { RoleTemplatesController } from './role-templates.controller';
import { RoleTemplatesService } from './role-templates.service';
import { TrustedOrigins } from './trusted-origins';

/**
 * The Application registry, client credentials, Application Schemas and Role Templates. Platform-level
 * only. Exports TrustedOrigins (behind CORS) and CookieOriginGuard, since Applications' allowed
 * origins may call the API and its cookie endpoints from a browser.
 */
@Module({
  imports: [AccessTokenModule, AuditModule],
  controllers: [ApplicationsController, RoleTemplatesController],
  providers: [ApplicationsService, RoleTemplatesService, ClientCredentialsGuard, CookieOriginGuard, TrustedOrigins],
  exports: [ApplicationsService, RoleTemplatesService, ClientCredentialsGuard, CookieOriginGuard, TrustedOrigins],
})
export class ApplicationsModule {}
