import { Module } from '@nestjs/common';
import { AccessTokenModule } from '../access-token/access-token.module';
import { ApplicationsModule } from '../applications/applications.module';
import { AuditModule } from '../audit/audit.module';
import { SessionsModule } from '../sessions/sessions.module';
import { TenancyModule } from '../tenancy/tenancy.module';
import { AuthorizationRequestValidator } from './authorization-request';
import { OAuthLoginController } from './oauth-login.controller';
import { OAuthLoginService } from './oauth-login.service';
import { OAuthTokenService } from './oauth-token.service';
import { OAuthController } from './oauth.controller';

/** Sentinel as an OAuth 2.0 authorization server: the authorize and token endpoints and the hosted login pages. */
@Module({
  imports: [AccessTokenModule, ApplicationsModule, AuditModule, SessionsModule, TenancyModule],
  controllers: [OAuthController, OAuthLoginController],
  providers: [OAuthTokenService, AuthorizationRequestValidator, OAuthLoginService],
})
export class AuthorizationServerModule {}
