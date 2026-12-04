import { Injectable, NotFoundException } from '@nestjs/common';
import { AuditLog } from '../audit/audit-log.service';
import { PrismaService } from '../prisma/prisma.service';
import { RefreshTokenService } from '../sessions/refresh-token.service';

/** A Consent as the User's settings show it. */
export interface ConsentSummary {
  readonly applicationId: string;
  readonly applicationName: string;
  readonly scopes: readonly string[];
  readonly grantedAt: Date;
  readonly updatedAt: Date;
}

/**
 * A User's own Consents. Consents are platform-level (the User's, across every Tenant), so they are
 * read and withdrawn without a Tenant context, always filtered by the User.
 */
@Injectable()
export class ConsentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly refreshTokens: RefreshTokenService,
    private readonly audit: AuditLog,
  ) {}

  /** The Scopes the User has consented to for the Application, or null with no Consent. */
  async consentedScopes(userId: string, applicationId: string): Promise<readonly string[] | null> {
    const consent = await this.prisma.consent.findUnique({
      where: { userId_applicationId: { userId, applicationId } },
      select: { scopes: true },
    });
    return consent?.scopes ?? null;
  }

  async list(userId: string): Promise<ConsentSummary[]> {
    const consents = await this.prisma.consent.findMany({
      where: { userId },
      orderBy: { application: { name: 'asc' } },
      select: { applicationId: true, scopes: true, createdAt: true, updatedAt: true, application: { select: { name: true } } },
    });
    return consents.map((consent) => ({
      applicationId: consent.applicationId,
      applicationName: consent.application.name,
      scopes: consent.scopes,
      grantedAt: consent.createdAt,
      updatedAt: consent.updatedAt,
    }));
  }

  /**
   * Withdraws the User's Consent for the Application: deletes it, revokes the refresh tokens the
   * Application holds for the User and discards codes not yet exchanged. Access tokens already
   * issued expire within 10 minutes. 404 when there is no such Consent.
   */
  async withdraw(userId: string, applicationId: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.consent.deleteMany({ where: { userId, applicationId } });
      if (count === 0) throw new NotFoundException('You have not given that Application consent.');
      // Codes first: deleting one being exchanged waits for that exchange to commit, so the revoke
      // below then sees any refresh chain it started.
      await tx.authorizationCode.deleteMany({ where: { userId, applicationId, usedAt: null } });
      const revoked = await this.refreshTokens.revokeApplicationChainsIn(tx, userId, applicationId);
      await this.audit.recordIn(tx, {
        tenantId: null,
        eventType: 'oauth.consent_withdrawn',
        actorUserId: userId,
        target: { type: 'application', id: applicationId },
        applicationId,
        payload: { revokedRefreshChains: revoked },
      });
    });
  }
}
