import { BadRequestException, ForbiddenException, Injectable, NotImplementedException, UnauthorizedException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { ScopedPrisma } from '../prisma/scoped-prisma';
import { type LoginSession, RefreshTokenService } from '../sessions/refresh-token.service';
import { TenancyService, type TenantMembership } from '../tenancy/tenancy.service';
import { type AuthorizationRequest, AuthorizationRequestValidator, errorRedirect, parseQueryString } from './authorization-request';
import type { ConsentDecision } from './dto/authorization-step.dto';

/** A Tenant the User may log in to the Application through. */
export interface TenantChoice {
  readonly tenantId: string;
  readonly tenantName: string;
}

/** What the hosted page shows next. */
export type AuthorizationStep =
  /** Pick one of these Tenants (empty: none of the User's Tenants has enabled the Application). */
  | {
      readonly step: 'choose-tenant';
      readonly applicationName: string;
      readonly tenants: readonly TenantChoice[];
    }
  /** Approve these Scopes for the Application in the chosen Tenant. */
  | {
      readonly step: 'consent';
      readonly applicationName: string;
      readonly tenantName: string;
      readonly scopes: readonly string[];
    }
  /** Leave Sentinel for this URL: the Application's redirect URI with error= (or, later, code=). */
  | { readonly step: 'redirect'; readonly redirect: string };

/** Answered when the refresh cookie is missing or no longer usable: the page then shows the login form. */
export const LOGIN_REQUIRED_MESSAGE = 'Log in to continue';

/**
 * The hosted pages of the Authorization Code flow. Their session is Sentinel's refresh cookie: it
 * is read, never rotated, so the console in another tab keeps working. Each step re-validates the
 * whole authorization request, so the browser can't change what the User approves.
 */
@Injectable()
export class OAuthLoginService {
  constructor(
    private readonly validator: AuthorizationRequestValidator,
    private readonly refreshTokens: RefreshTokenService,
    private readonly tenancy: TenancyService,
    private readonly scoped: ScopedPrisma,
    private readonly prisma: PrismaService,
  ) {}

  async step(
    refreshToken: string | undefined,
    rawRequest: string,
    tenantId: string | undefined,
    decision: ConsentDecision | undefined,
  ): Promise<AuthorizationStep> {
    const outcome = await this.validator.validate(parseQueryString(rawRequest));
    if (outcome.kind === 'error-page') throw new BadRequestException(outcome.description);
    if (outcome.kind === 'redirect-error') return { step: 'redirect', redirect: outcome.redirect };
    const { request } = outcome;

    const session = refreshToken === undefined ? null : await this.refreshTokens.sessionOfUsable(refreshToken);
    if (!session) throw new UnauthorizedException(LOGIN_REQUIRED_MESSAGE);

    if (tenantId === undefined) {
      if (decision !== undefined) throw new BadRequestException('Choose a Tenant before answering the consent page');
      const tenants = await this.tenantChoices(session, request);
      return { step: 'choose-tenant', applicationName: request.application.name, tenants };
    }
    const membership = await this.chosenMembership(session, request, tenantId);

    if (decision === 'deny') {
      return { step: 'redirect', redirect: errorRedirect(request.redirectUri, 'access_denied', 'The User did not consent', request.state) };
    }
    if (decision === 'approve') {
      await this.storeConsent(session.userId, request);
    } else if (request.forceConsent || !(await this.hasConsent(session.userId, request))) {
      return { step: 'consent', applicationName: request.application.name, tenantName: membership.tenantName, scopes: request.scopes };
    }
    return this.authorized();
  }

  /** The request is authorized: the User, Tenant and Scopes are settled. Issuing the code comes next. */
  private authorized(): AuthorizationStep {
    throw new NotImplementedException('Authorization codes are not issued yet');
  }

  /** True when the User's Consent for the Application covers every requested Scope. */
  private async hasConsent(userId: string, request: AuthorizationRequest): Promise<boolean> {
    const consent = await this.prisma.consent.findUnique({
      where: { userId_applicationId: { userId, applicationId: request.application.id } },
      select: { scopes: true },
    });
    return consent !== null && request.scopes.every((scope) => consent.scopes.includes(scope));
  }

  /**
   * Records the User's approval of the requested Scopes. A Consent already on file is widened, never
   * narrowed: approving fewer Scopes later doesn't withdraw the others. One statement, so two
   * approvals at once can't lose either's Scopes.
   */
  private async storeConsent(userId: string, request: AuthorizationRequest): Promise<void> {
    const scopes = [...request.scopes];
    await this.prisma.$executeRaw`
      INSERT INTO consents (id, "userId", "applicationId", scopes, "createdAt", "updatedAt")
      VALUES (gen_random_uuid(), ${userId}::uuid, ${request.application.id}::uuid, ${scopes}::text[], now(), now())
      ON CONFLICT ("userId", "applicationId") DO UPDATE
      SET scopes = ARRAY(SELECT DISTINCT unnest(consents.scopes || EXCLUDED.scopes) ORDER BY 1), "updatedAt" = now()`;
  }

  /** The User's Tenants that are not suspended and have the Application enabled, in Membership order. */
  private async tenantChoices(session: LoginSession, request: AuthorizationRequest): Promise<TenantChoice[]> {
    const memberships = await this.tenancy.listForUser(session.userId);
    const usable = await Promise.all(
      memberships.map(async (membership) => (await this.isUsable(membership, request)) ? membership : null),
    );
    return usable
      .filter((membership): membership is TenantMembership => membership !== null)
      .map((membership) => ({ tenantId: membership.tenantId, tenantName: membership.tenantName }));
  }

  /** The User's Membership in the chosen Tenant; 403 unless it is one of tenantChoices. */
  private async chosenMembership(session: LoginSession, request: AuthorizationRequest, tenantId: string): Promise<TenantMembership> {
    const membership = await this.tenancy.findMembership(session.userId, tenantId);
    if (!membership || !(await this.isUsable(membership, request))) {
      throw new ForbiddenException(`That Tenant doesn't use ${request.application.name}, or you can't log in to it.`);
    }
    return membership;
  }

  private async isUsable(membership: TenantMembership, request: AuthorizationRequest): Promise<boolean> {
    if (membership.suspended) return false;
    const enablement = await this.scoped.inTenant(membership.tenantId, (tx) =>
      tx.enablement.findUnique({
        where: { tenantId_applicationId: { tenantId: membership.tenantId, applicationId: request.application.id } },
        select: { disabledAt: true },
      }),
    );
    return enablement !== null && enablement.disabledAt === null;
  }
}
