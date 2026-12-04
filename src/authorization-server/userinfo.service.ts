import { Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import type { ApplicationUserTokenClaims, OidcUserClaims } from '../access-token/access-token.service';
import { ApplicationsService } from '../applications/applications.service';
import { IdentityService, type UserProfile } from '../identity/identity.service';
import { ConsentsService } from './consents.service';
import { scopedUserClaims } from './oidc-claims';

/** The OpenID Connect Core section 5.3.2 userinfo response. */
export interface UserinfoResponse extends OidcUserClaims {
  readonly sub: string;
}

/** Why a token's claims can't be answered: the Application, the User or the Consent is gone. */
const STALE_TOKEN = 'The access token no longer stands for a User who consents to this Application';

/**
 * The userinfo endpoint's answer for a verified access token. The token alone isn't trusted for what
 * may have changed since it was issued: the Application must still be registered, the User must still
 * exist and must still consent, and only claims for Scopes both the token and the current Consent
 * cover are released. So withdrawing a Consent, or consenting again to fewer Scopes, applies at once.
 */
@Injectable()
export class UserinfoService {
  constructor(
    private readonly applications: ApplicationsService,
    private readonly identity: IdentityService,
    private readonly consents: ConsentsService,
  ) {}

  async userinfo(claims: ApplicationUserTokenClaims): Promise<UserinfoResponse> {
    const application = await this.applications.findByClientId(claims.clientId);
    if (application === null) throw new UnauthorizedException(STALE_TOKEN);
    const consented = await this.consents.consentedScopes(claims.sub, application.id);
    if (consented === null) throw new UnauthorizedException(STALE_TOKEN);
    const scopes = claims.scopes.filter((scope) => consented.includes(scope));
    return { sub: claims.sub, ...scopedUserClaims(await this.profileOf(claims.sub), scopes) };
  }

  private async profileOf(userId: string): Promise<UserProfile> {
    try {
      return await this.identity.getProfile(userId);
    } catch (error: unknown) {
      if (error instanceof NotFoundException) throw new UnauthorizedException(STALE_TOKEN);
      throw error;
    }
  }
}
