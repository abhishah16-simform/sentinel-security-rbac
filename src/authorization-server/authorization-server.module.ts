import { Module } from '@nestjs/common';
import { AccessTokenModule } from '../access-token/access-token.module';
import { ApplicationsModule } from '../applications/applications.module';
import { AuditModule } from '../audit/audit.module';
import { OAuthController } from './oauth.controller';
import { OAuthTokenService } from './oauth-token.service';

/** Sentinel as an OAuth 2.0 authorization server: the token endpoint and its Client Credentials grant. */
@Module({
  imports: [AccessTokenModule, ApplicationsModule, AuditModule],
  controllers: [OAuthController],
  providers: [OAuthTokenService],
})
export class AuthorizationServerModule {}
