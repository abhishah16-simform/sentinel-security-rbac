import { Injectable, Logger } from '@nestjs/common';
import type { Prisma, RefreshChain } from '@prisma/client';
import type { AuditEventType } from '../audit/audit-event-types';
import { type AuditEventInput, AuditLog, type AuditPayload } from '../audit/audit-log.service';
import { generateOpaqueToken, hashOpaqueToken } from '../common/opaque-token';
import { isTenantSuspended } from '../common/tenant-suspended';
import { PrismaService } from '../prisma/prisma.service';
import type { ScopedTransaction } from '../prisma/scoped-prisma';
import type { ActiveTenantRef } from '../tenancy/tenancy.service';

export const REFRESH_TOKEN_TTL_MS = 14 * 24 * 60 * 60 * 1000;

/** A chain's Active Tenant, or null unless both the Tenant and the Membership are set. */
function activeTenantOf(chain: RefreshChain): ActiveTenantRef | null {
  return chain.activeTenantId !== null && chain.activeMembershipId !== null
    ? { tenantId: chain.activeTenantId, membershipId: chain.activeMembershipId }
    : null;
}

/** An Audit Log entry about one login (refresh chain), acted on by its User. */
function sessionEvent(
  chain: Pick<RefreshChain, 'id' | 'userId'>,
  tenantId: string | null,
  eventType: AuditEventType,
  payload?: AuditPayload,
): AuditEventInput {
  return { tenantId, eventType, actorUserId: chain.userId, target: { type: 'session', id: chain.id }, payload };
}

/** A login a usable refresh cookie belongs to, for the hosted OAuth pages, which use it as their session. */
export interface LoginSession {
  readonly chainId: string;
  readonly userId: string;
  /** When the User logged in (the OIDC auth_time). */
  readonly authTime: Date;
  /** How they logged in, as OIDC amr values. */
  readonly amr: readonly string[];
}

export interface IssuedRefreshToken {
  readonly token: string;
  readonly expiresAt: Date;
}

/** What an Application's refresh chain starts from: a redeemed authorization code. */
export interface ApplicationChainStart {
  readonly userId: string;
  readonly applicationId: string;
  readonly scopes: readonly string[];
  readonly amr: readonly string[];
  readonly activeTenant: ActiveTenantRef;
}

/** A chain's first refresh token, with the chain's ID. */
export interface StartedChain extends IssuedRefreshToken {
  readonly chainId: string;
}

export interface RotateOptions {
  /** Make this the login's Active Tenant, unless it is suspended. */
  readonly switchTo?: ActiveTenantRef;
  /**
   * The Application the token must have been issued to; null (the default) for Sentinel's own
   * logins. A token from another client's chain is rejected without being used.
   */
  readonly applicationId?: string | null;
  /**
   * The Scopes the new tokens are to carry. Each must be granted to the chain, or the token is
   * refused with 'scope-not-granted' without being used.
   */
  readonly scopes?: readonly string[];
}

export type RotationResult =
  | {
      readonly kind: 'rotated';
      readonly userId: string;
      /** The login's Active Tenant after this rotation; null until one is chosen. */
      readonly activeTenant: ActiveTenantRef | null;
      /** The Scopes granted to the chain's Application; empty for Sentinel's own logins. */
      readonly scopes: readonly string[];
      readonly next: IssuedRefreshToken;
    }
  | { readonly kind: 'rejected' }
  /** Switching into a Suspended Tenant was refused; the token was not used. */
  | { readonly kind: 'tenant-suspended' }
  /** options.scopes asked for a Scope the chain wasn't granted; the token was not used. */
  | { readonly kind: 'scope-not-granted'; readonly notGranted: readonly string[] }
  | { readonly kind: 'reused'; readonly userId: string; readonly chainId: string };

/**
 * Opaque refresh tokens grouped into chains, one chain per login. Each token works once and
 * is replaced on use. Presenting a token that was already used revokes its whole chain.
 * Every change is recorded in the Audit Log in the same transaction: in the chain's Active
 * Tenant's chain when it has one, otherwise in the platform chain.
 */
@Injectable()
export class RefreshTokenService {
  private readonly logger = new Logger(RefreshTokenService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditLog,
  ) {}

  /**
   * Starts a new chain for a completed login inside the caller's transaction and returns its first
   * token. Records the login, noting whether an MFA code was checked, and keeps how the User
   * authenticated as OIDC amr values for ID tokens.
   */
  async startChainIn(
    tx: ScopedTransaction,
    userId: string,
    { mfa }: { readonly mfa: boolean },
  ): Promise<IssuedRefreshToken> {
    const chain = await tx.refreshChain.create({ data: { userId, amr: mfa ? ['pwd', 'mfa'] : ['pwd'] } });
    await this.audit.recordIn(tx, sessionEvent(chain, null, 'auth.login_succeeded', { mfa }));
    return this.issueInChain(tx, chain.id, null);
  }

  /**
   * Starts a chain for an Application inside the caller's transaction (Authorization Code flow with
   * offline_access). Its tokens go to that client only, in the token response body; the cookie
   * endpoints refuse them. Recorded by the caller, with the tokens issued alongside.
   */
  async startApplicationChainIn(tx: ScopedTransaction, start: ApplicationChainStart): Promise<StartedChain> {
    const chain = await tx.refreshChain.create({
      data: {
        userId: start.userId,
        applicationId: start.applicationId,
        scopes: [...start.scopes],
        amr: [...start.amr],
        activeTenantId: start.activeTenant.tenantId,
        activeMembershipId: start.activeTenant.membershipId,
      },
    });
    const first = await this.issueInChain(tx, chain.id, start.activeTenant.tenantId);
    return { chainId: chain.id, ...first };
  }

  /**
   * The User a refresh token belongs to, if the token is usable right now (unused, unexpired,
   * chain not revoked), without using it. Null otherwise; callers must then still call rotate()
   * so that a reused token revokes its chain.
   */
  async ownerOfUsable(token: string): Promise<string | null> {
    const found = await this.prisma.refreshToken.findFirst({
      where: {
        tokenHash: hashOpaqueToken(token),
        usedAt: null,
        expiresAt: { gt: new Date() },
        chain: { revokedAt: null, applicationId: null },
      },
      select: { chain: { select: { userId: true } } },
    });
    return found?.chain.userId ?? null;
  }

  /**
   * The Sentinel login a refresh token belongs to, if the token is usable right now, without using
   * it: the hosted OAuth pages treat the refresh cookie as their session. Null otherwise, and for a
   * chain issued to an Application, whose tokens never belong in Sentinel's cookie.
   */
  async sessionOfUsable(token: string): Promise<LoginSession | null> {
    const found = await this.prisma.refreshToken.findFirst({
      where: {
        tokenHash: hashOpaqueToken(token),
        usedAt: null,
        expiresAt: { gt: new Date() },
        chain: { revokedAt: null, applicationId: null },
      },
      select: { chain: { select: { id: true, userId: true, createdAt: true, amr: true } } },
    });
    if (!found) return null;
    const { chain } = found;
    return { chainId: chain.id, userId: chain.userId, authTime: chain.createdAt, amr: chain.amr };
  }

  /**
   * Uses a refresh token once, returning its replacement in the same chain, or revokes the chain
   * if the token was already used. With switchTo, the login's Active Tenant changes as well, unless
   * that Tenant is suspended. A suspended Active Tenant is dropped from the login. The token must
   * belong to options.applicationId's chain (Sentinel's own when null).
   */
  async rotate(token: string, { switchTo, applicationId = null, scopes }: RotateOptions = {}): Promise<RotationResult> {
    const tokenHash = hashOpaqueToken(token);
    const result = await this.prisma.$transaction(async (tx): Promise<RotationResult> => {
      const tokenChain = await tx.refreshToken.findUnique({ where: { tokenHash }, select: { chainId: true } });
      if (!tokenChain) return { kind: 'rejected' };

      // Lock the chain so rotation, reuse detection and logout of one login are serialized.
      await tx.$executeRaw`SELECT 1 FROM refresh_chains WHERE id = ${tokenChain.chainId}::uuid FOR UPDATE`;
      const chain = await tx.refreshChain.findUnique({ where: { id: tokenChain.chainId } });
      // Re-read the token now that the chain is locked, so its state can't change under us.
      const current = await tx.refreshToken.findUnique({ where: { tokenHash } });
      if (!chain || !current || chain.revokedAt !== null) return { kind: 'rejected' };
      // Bound to its client (RFC 6749 section 10.4): another client's token is refused, not used.
      if (chain.applicationId !== applicationId) return { kind: 'rejected' };

      const now = new Date();
      if (current.usedAt !== null) {
        await this.revokeChains(tx, { id: chain.id }, now);
        // The Tenant recorded in the reused token, not the login's current one: the token may predate a
        // switch, or the login may since have dropped a suspended Tenant.
        await this.audit.recordIn(tx, sessionEvent(chain, current.activeTenantId, 'auth.refresh_token_reused'));
        return { kind: 'reused', userId: chain.userId, chainId: chain.id };
      }
      if (current.expiresAt <= now) return { kind: 'rejected' };
      const notGranted = (scopes ?? []).filter((scope) => !chain.scopes.includes(scope));
      if (notGranted.length > 0) return { kind: 'scope-not-granted', notGranted };

      if (switchTo && (await isTenantSuspended(tx, switchTo.tenantId, { lock: true }))) return { kind: 'tenant-suspended' };
      // A login whose Active Tenant was suspended keeps going without it: no new token names that Tenant.
      const kept = activeTenantOf(chain);
      const activeTenant = switchTo ?? (kept && !(await isTenantSuspended(tx, kept.tenantId, { lock: true })) ? kept : null);

      await tx.refreshToken.update({ where: { id: current.id }, data: { usedAt: now } });
      const changed =
        chain.activeTenantId !== (activeTenant?.tenantId ?? null) ||
        chain.activeMembershipId !== (activeTenant?.membershipId ?? null);
      if (changed) {
        // Switching, or clearing a Tenant that was suspended or whose Membership was deleted (the FK
        // nulled only the Membership).
        await tx.refreshChain.update({
          where: { id: chain.id },
          data: { activeTenantId: activeTenant?.tenantId ?? null, activeMembershipId: activeTenant?.membershipId ?? null },
        });
      }
      // A routine refresh isn't recorded: pages refresh every few minutes, which buried real events.
      // Logins, Tenant switches, logouts and reused tokens (above) still are.
      if (switchTo) {
        await this.audit.recordIn(
          tx,
          sessionEvent(chain, switchTo.tenantId, 'tenant.switched', {
            membershipId: switchTo.membershipId,
            fromTenantId: chain.activeTenantId,
          }),
        );
      }
      const next = await this.issueInChain(tx, chain.id, activeTenant?.tenantId ?? null);
      return { kind: 'rotated', userId: chain.userId, activeTenant, scopes: chain.scopes, next };
    });

    if (result.kind === 'reused') {
      this.logger.warn(`Refresh token reuse detected; revoked chain ${result.chainId} of user ${result.userId}`);
    }
    return result;
  }

  /**
   * Revokes the chain the given token belongs to (log out on this device). Unknown tokens and
   * chains that are already revoked are ignored.
   */
  async revokeChainOf(token: string): Promise<void> {
    const found = await this.prisma.refreshToken.findUnique({
      where: { tokenHash: hashOpaqueToken(token) },
      select: { chain: { select: { id: true, userId: true, activeTenantId: true, applicationId: true } } },
    });
    // An Application's chain is never in Sentinel's cookie, so logging out can't end it.
    if (!found || found.chain.applicationId !== null) return;
    const { chain } = found;
    await this.prisma.$transaction(async (tx) => {
      if ((await this.revokeChains(tx, { id: chain.id }, new Date())) === 0) return;
      await this.audit.recordIn(tx, sessionEvent(chain, chain.activeTenantId, 'auth.logged_out'));
    });
  }

  /**
   * Revokes every chain the User holds inside the caller's transaction, without an audit entry of
   * its own (the caller records why). Returns how many were still live.
   */
  revokeAllIn(tx: ScopedTransaction, userId: string): Promise<number> {
    return this.revokeChains(tx, { userId }, new Date());
  }

  /** Revokes one chain inside the caller's transaction, without an audit entry. True if it was live. */
  async revokeChainIn(tx: ScopedTransaction, chainId: string): Promise<boolean> {
    return (await this.revokeChains(tx, { id: chainId }, new Date())) > 0;
  }

  /**
   * Revokes the User's chains issued to one Application inside the caller's transaction, without an
   * audit entry (the caller records why). Returns how many were still live.
   */
  revokeApplicationChainsIn(tx: ScopedTransaction, userId: string, applicationId: string): Promise<number> {
    return this.revokeChains(tx, { userId, applicationId }, new Date());
  }

  /** Revokes every chain the User holds (log out everywhere). Recorded in the platform chain. */
  async revokeAllForUser(userId: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const revoked = await this.revokeAllIn(tx, userId);
      await this.audit.recordIn(tx, {
        tenantId: null,
        eventType: 'auth.logged_out_everywhere',
        actorUserId: userId,
        target: { type: 'user', id: userId },
        payload: { revokedSessions: revoked },
      });
    });
  }

  /** Issues the chain's next token, recording the Active Tenant it is issued for (null for none). */
  private async issueInChain(tx: ScopedTransaction, chainId: string, activeTenantId: string | null): Promise<IssuedRefreshToken> {
    const token = generateOpaqueToken();
    const expiresAt = new Date(Date.now() + REFRESH_TOKEN_TTL_MS);
    await tx.refreshToken.create({ data: { chainId, tokenHash: hashOpaqueToken(token), activeTenantId, expiresAt } });
    return { token, expiresAt };
  }

  private async revokeChains(
    tx: ScopedTransaction,
    where: Prisma.RefreshChainWhereInput,
    now: Date,
  ): Promise<number> {
    const { count } = await tx.refreshChain.updateMany({ where: { ...where, revokedAt: null }, data: { revokedAt: now } });
    return count;
  }
}
