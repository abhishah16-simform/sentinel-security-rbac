import { Module } from '@nestjs/common';
import { AccessTokenModule } from '../access-token/access-token.module';
import { ApplicationsModule } from '../applications/applications.module';
import { AuditModule } from '../audit/audit.module';
import { AuthorizationRequestValidator } from './authorization-request';
import { OAuthTokenService } from './oauth-token.service';
import { OAuthController } from './oauth.controller';

/** Sentinel as an OAuth 2.0 authorization server: the authorize and token endpoints. */
@Module({
  imports: [AccessTokenModule, ApplicationsModule, AuditModule],
  controllers: [OAuthController],
  providers: [OAuthTokenService, AuthorizationRequestValidator],
})
export class AuthorizationServerModule {}
