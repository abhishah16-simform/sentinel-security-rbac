import { Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import type { ApplicationUserTokenClaims } from '../access-token/access-token.service';
import { ApplicationsService } from '../applications/applications.service';
import { IdentityService, type UserProfile } from '../identity/identity.service';
import { PrismaService } from '../prisma/prisma.service';
import { scopedUserClaims } from './oidc-claims';

/** The OpenID Connect Core section 5.3.2 userinfo response. */
export interface UserinfoResponse {
  readonly sub: string;
  readonly email?: string;
  readonly email_verified?: boolean;
  readonly name?: string;
}

/** Why a token's claims can't be answered: the Application, the User or the Consent is gone. */
const STALE_TOKEN = 'The access token no longer stands for a User who consents to this Application';

/**
 * The userinfo endpoint's answer for a verified access token. The token alone isn't trusted for what
 * may have changed since it was issued: the Application must still be registered, the User must still
 * exist and the Consent must not have been withdrawn, so withdrawing a Consent stops userinfo at once.
 */
@Injectable()
export class UserinfoService {
  constructor(
    private readonly applications: ApplicationsService,
    private readonly identity: IdentityService,
    private readonly prisma: PrismaService,
  ) {}

  async userinfo(claims: ApplicationUserTokenClaims): Promise<UserinfoResponse> {
    const application = await this.applications.findByClientId(claims.clientId);
    if (application === null) throw new UnauthorizedException(STALE_TOKEN);
    // Consents are platform-level: the User's own, across every Tenant.
    const consent = await this.prisma.consent.findUnique({
      where: { userId_applicationId: { userId: claims.sub, applicationId: application.id } },
      select: { id: true },
    });
    if (consent === null) throw new UnauthorizedException(STALE_TOKEN);

    const { email, name } = scopedUserClaims(await this.profileOf(claims.sub), claims.scopes);
    return {
      sub: claims.sub,
      ...(email ? { email: email.email, email_verified: email.verified } : {}),
      ...(name === undefined ? {} : { name }),
    };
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
