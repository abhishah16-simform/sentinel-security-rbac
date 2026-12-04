import { Module } from '@nestjs/common';
import { AccessTokenModule } from '../access-token/access-token.module';
import { ApplicationsModule } from '../applications/applications.module';
import { AuditModule } from '../audit/audit.module';
import { IdentityModule } from '../identity/identity.module';
import { SessionsModule } from '../sessions/sessions.module';
import { TenancyModule } from '../tenancy/tenancy.module';
import { AuthorizationCodeService } from './authorization-codes.service';
import { AuthorizationRequestValidator } from './authorization-request';
import { ConsentsController } from './consents.controller';
import { ConsentsService } from './consents.service';
import { DiscoveryController } from './discovery.controller';
import { OAuthLoginController } from './oauth-login.controller';
import { OAuthLoginService } from './oauth-login.service';
import { OAuthTokenService } from './oauth-token.service';
import { OAuthController } from './oauth.controller';
import { SentinelOriginGuard } from './sentinel-origin.guard';
import { UserinfoController } from './userinfo.controller';
import { UserinfoService } from './userinfo.service';

/**
 * Sentinel as an OAuth 2.0 authorization server and OpenID Connect provider: the authorize, token and
 * userinfo endpoints, the discovery document, the hosted login pages and the User's Consents. Exports AuthorizationCodeService to the Scheduler, which deletes
 * expired codes.
 */
@Module({
  imports: [AccessTokenModule, ApplicationsModule, AuditModule, IdentityModule, SessionsModule, TenancyModule],
  controllers: [OAuthController, OAuthLoginController, ConsentsController, UserinfoController, DiscoveryController],
  providers: [OAuthTokenService, AuthorizationRequestValidator, OAuthLoginService, AuthorizationCodeService, ConsentsService, SentinelOriginGuard, UserinfoService],
  exports: [AuthorizationCodeService],
})
export class AuthorizationServerModule {}
