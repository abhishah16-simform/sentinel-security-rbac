import { BadRequestException, ForbiddenException, Injectable, UnauthorizedException } from '@nestjs/common';
import { AuditLog } from '../audit/audit-log.service';
import { PrismaService } from '../prisma/prisma.service';
import { ScopedPrisma } from '../prisma/scoped-prisma';
import { type LoginSession, RefreshTokenService } from '../sessions/refresh-token.service';
import { TenancyService, type TenantMembership } from '../tenancy/tenancy.service';
import { isApplicationEnabledIn } from './application-enabled';
import { AuthorizationCodeService } from './authorization-codes.service';
import { type AuthorizationRequest, AuthorizationRequestValidator, errorRedirect, parseQueryString } from './authorization-request';
import { ConsentsService } from './consents.service';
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
  /** Leave Sentinel for this URL: the Application's redirect URI with code= or error=. */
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
    private readonly codes: AuthorizationCodeService,
    private readonly audit: AuditLog,
    private readonly consents: ConsentsService,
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
      await this.audit.record({
        tenantId: membership.tenantId,
        eventType: 'oauth.authorization_denied',
        actorUserId: session.userId,
        target: { type: 'application', id: request.application.id },
        applicationId: request.application.id,
        payload: { membershipId: membership.membershipId, scope: request.scopes.join(' ') },
      });
      return { step: 'redirect', redirect: errorRedirect(request.redirectUri, 'access_denied', 'The User did not consent', request.state) };
    }
    if (decision === 'approve') {
      await this.storeConsent(session.userId, request);
    } else if (request.forceConsent || !(await this.hasConsent(session.userId, request))) {
      return { step: 'consent', applicationName: request.application.name, tenantName: membership.tenantName, scopes: request.scopes };
    }
    // Authorized: the User, Membership and Scopes are settled, so the code can be issued.
    const redirect = await this.codes.issue(request, {
      userId: session.userId,
      membershipId: membership.membershipId,
      tenantId: membership.tenantId,
      authTime: session.authTime,
      amr: session.amr,
    });
    return { step: 'redirect', redirect };
  }

  /** True when the User's Consent for the Application covers every requested Scope. */
  private async hasConsent(userId: string, request: AuthorizationRequest): Promise<boolean> {
    const consented = await this.consents.consentedScopes(userId, request.application.id);
    return consented !== null && request.scopes.every((scope) => consented.includes(scope));
  }

  /**
   * Records the User's approval of the requested Scopes. A Consent already on file is widened, never
   * narrowed: approving fewer Scopes later doesn't withdraw the others. One statement, so two
   * approvals at once can't lose either's Scopes. A Consent is the User's across Tenants, so it is
   * recorded in the platform chain.
   */
  private async storeConsent(userId: string, request: AuthorizationRequest): Promise<void> {
    const scopes = [...request.scopes];
    await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`
        INSERT INTO consents (id, "userId", "applicationId", scopes, "createdAt", "updatedAt")
        VALUES (gen_random_uuid(), ${userId}::uuid, ${request.application.id}::uuid, ${scopes}::text[], now(), now())
        ON CONFLICT ("userId", "applicationId") DO UPDATE
        SET scopes = ARRAY(SELECT DISTINCT unnest(consents.scopes || EXCLUDED.scopes) ORDER BY 1), "updatedAt" = now()`;
      await this.audit.recordIn(tx, {
        tenantId: null,
        eventType: 'oauth.consent_granted',
        actorUserId: userId,
        target: { type: 'application', id: request.application.id },
        applicationId: request.application.id,
        payload: { scope: scopes.join(' ') },
      });
    });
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
    return this.scoped.inTenant(membership.tenantId, (tx) => isApplicationEnabledIn(tx, membership.tenantId, request.application.id));
  }
}
