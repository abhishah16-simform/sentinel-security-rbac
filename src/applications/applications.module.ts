import { Module } from '@nestjs/common';
import { AccessTokenModule } from '../access-token/access-token.module';
import { AuditModule } from '../audit/audit.module';
import { ApplicationsController } from './applications.controller';
import { ApplicationsService } from './applications.service';
import { ClientCredentialsGuard } from './client-credentials.guard';
import { CookieOriginGuard } from './cookie-origin.guard';
import { RoleTemplatesController } from './role-templates.controller';
import { RoleTemplatesService } from './role-templates.service';

/**
 * The Application registry, client credentials, Application Schemas and Role Templates. Platform-level
 * only. Exports CookieOriginGuard, since an Application's allowed origins may use cookie endpoints.
 */
@Module({
  imports: [AccessTokenModule, AuditModule],
  controllers: [ApplicationsController, RoleTemplatesController],
  providers: [ApplicationsService, RoleTemplatesService, ClientCredentialsGuard, CookieOriginGuard],
  exports: [ApplicationsService, RoleTemplatesService, ClientCredentialsGuard, CookieOriginGuard],
})
export class ApplicationsModule {}
