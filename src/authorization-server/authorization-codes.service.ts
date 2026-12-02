import { createHash, timingSafeEqual } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { type ApplicationSummary } from '../applications/applications.service';
import { AuditLog } from '../audit/audit-log.service';
import { generateOpaqueToken, hashOpaqueToken } from '../common/opaque-token';
import { isTenantSuspended } from '../common/tenant-suspended';
import { PrismaService } from '../prisma/prisma.service';
import { ScopedPrisma } from '../prisma/scoped-prisma';
import { REFRESH_TOKEN_TTL_MS, RefreshTokenService, type StartedChain } from '../sessions/refresh-token.service';
import { isApplicationEnabledIn } from './application-enabled';
import type { AuthorizationRequest } from './authorization-request';

/** How long an authorization code can be exchanged for tokens. */
const AUTHORIZATION_CODE_TTL_MS = 60 * 1000;

/** Who a code is issued to: the logged-in User, their chosen Membership, and how they authenticated. */
export interface CodeHolder {
  readonly userId: string;
  readonly membershipId: string;
  readonly tenantId: string;
  readonly authTime: Date;
  readonly amr: readonly string[];
}

/** What the token request presents alongside the code; each must match what the code is bound to. */
export interface CodeExchange {
  readonly code: string;
  readonly redirectUri: string;
  readonly codeVerifier: string;
}

/** A code that was just exchanged: what the tokens carry, and the refresh token if offline_access was granted. */
export interface RedeemedCode extends CodeHolder {
  readonly scopes: readonly string[];
  readonly nonce: string | null;
  readonly refreshToken: StartedChain | null;
}

export type RedeemOutcome =
  | { readonly kind: 'redeemed'; readonly code: RedeemedCode }
  /** invalid_grant, with the reason. A reused code has also revoked what it issued by now. */
  | { readonly kind: 'refused'; readonly description: string };

const UNKNOWN_CODE = 'The authorization code is invalid, expired or already used';

function refused(description: string): RedeemOutcome {
  return { kind: 'refused', description };
}

/** RFC 7636 section 4.6: BASE64URL(SHA256(ASCII(code_verifier))) == code_challenge, compared in constant time. */
function pkceMatches(codeVerifier: string, codeChallenge: string): boolean {
  const computed = Buffer.from(createHash('sha256').update(codeVerifier, 'ascii').digest('base64url'));
  const expected = Buffer.from(codeChallenge);
  return computed.length === expected.length && timingSafeEqual(computed, expected);
}

/**
 * Authorization codes: random, only their hash stored, valid for 60 seconds and usable once. A code
 * is bound to the client, redirect URI, code challenge, User, Membership, Scopes and nonce. Presenting
 * a used code again revokes the refresh chain it issued; its access token, a 10-minute JWT, can't be
 * recalled and simply expires.
 */
@Injectable()
export class AuthorizationCodeService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly scoped: ScopedPrisma,
    private readonly refreshTokens: RefreshTokenService,
    private readonly audit: AuditLog,
  ) {}

  /** Issues a code for an authorized request and returns the redirect URI carrying it and state. */
  async issue(request: AuthorizationRequest, holder: CodeHolder): Promise<string> {
    const code = generateOpaqueToken();
    await this.prisma.$transaction(async (tx) => {
      const created = await tx.authorizationCode.create({
        data: {
          codeHash: hashOpaqueToken(code),
          applicationId: request.application.id,
          redirectUri: request.redirectUri,
          codeChallenge: request.codeChallenge,
          userId: holder.userId,
          membershipId: holder.membershipId,
          membershipTenantId: holder.tenantId,
          scopes: [...request.scopes],
          nonce: request.nonce,
          authTime: holder.authTime,
          amr: [...holder.amr],
          expiresAt: new Date(Date.now() + AUTHORIZATION_CODE_TTL_MS),
        },
        select: { id: true },
      });
      await this.audit.recordIn(tx, {
        tenantId: holder.tenantId,
        eventType: 'oauth.code_issued',
        actorUserId: holder.userId,
        target: { type: 'application', id: request.application.id },
        applicationId: request.application.id,
        payload: { codeId: created.id, membershipId: holder.membershipId, scope: request.scopes.join(' ') },
      });
    });
    const url = new URL(request.redirectUri);
    url.searchParams.append('code', code);
    if (request.state !== null) url.searchParams.append('state', request.state);
    return url.toString();
  }

  /**
   * Exchanges a code for what the tokens need, marking it used. With offline_access, starts the
   * Application's refresh chain in the same transaction. The Tenant must still be active and still
   * use the Application.
   */
  async redeem(application: ApplicationSummary, exchange: CodeExchange): Promise<RedeemOutcome> {
    const codeHash = hashOpaqueToken(exchange.code);
    const found = await this.prisma.authorizationCode.findUnique({ where: { codeHash }, select: { membershipTenantId: true } });
    if (!found) return refused(UNKNOWN_CODE);

    // In the code's Tenant, so the Enablement (Tenant-owned) can be read under RLS.
    return this.scoped.inTenant(found.membershipTenantId, async (tx): Promise<RedeemOutcome> => {
      // Lock the code so two exchanges of it are serialized: exactly one succeeds.
      await tx.$queryRaw`SELECT id FROM authorization_codes WHERE "codeHash" = ${codeHash} FOR UPDATE`;
      const code = await tx.authorizationCode.findUnique({ where: { codeHash } });
      if (!code) return refused(UNKNOWN_CODE);

      if (code.usedAt !== null) {
        const revoked = code.refreshChainId !== null && (await this.refreshTokens.revokeChainIn(tx, code.refreshChainId));
        await this.audit.recordIn(tx, {
          tenantId: code.membershipTenantId,
          eventType: 'oauth.code_reused',
          // Whoever presented it is unknown: the code may have been stolen.
          actorUserId: null,
          target: { type: 'user', id: code.userId },
          applicationId: code.applicationId,
          payload: { codeId: code.id, presentedBy: application.clientId, refreshChainRevoked: revoked },
        });
        return refused(UNKNOWN_CODE);
      }
      // A code for another client isn't used up by it (RFC 6749 section 4.1.3).
      if (code.applicationId !== application.id) return refused(UNKNOWN_CODE);
      if (code.expiresAt <= new Date()) return refused(UNKNOWN_CODE);
      if (code.redirectUri !== exchange.redirectUri) return refused('redirect_uri does not match the authorization request');
      if (!pkceMatches(exchange.codeVerifier, code.codeChallenge)) return refused('code_verifier does not match the code_challenge');
      if (await isTenantSuspended(tx, code.membershipTenantId, { lock: true })) return refused('The Tenant is suspended');
      if (!(await isApplicationEnabledIn(tx, code.membershipTenantId, application.id))) {
        return refused('The Tenant no longer uses this Application');
      }

      const activeTenant = { tenantId: code.membershipTenantId, membershipId: code.membershipId };
      const refreshToken = code.scopes.includes('offline_access')
        ? await this.refreshTokens.startApplicationChainIn(tx, {
            userId: code.userId,
            applicationId: application.id,
            scopes: code.scopes,
            amr: code.amr,
            activeTenant,
          })
        : null;
      await tx.authorizationCode.update({
        where: { id: code.id },
        data: { usedAt: new Date(), refreshChainId: refreshToken?.chainId ?? null },
      });
      return {
        kind: 'redeemed',
        code: {
          userId: code.userId,
          membershipId: code.membershipId,
          tenantId: code.membershipTenantId,
          authTime: code.authTime,
          amr: code.amr,
          scopes: code.scopes,
          nonce: code.nonce,
          refreshToken,
        },
      };
    });
  }

  /**
   * Deletes expired codes (the Scheduler). An unused one goes at once; a used one is kept until any
   * refresh chain it issued has expired as well, so presenting it again still revokes that chain.
   * Returns how many were deleted.
   */
  async deleteExpired(): Promise<number> {
    const now = Date.now();
    const { count } = await this.prisma.authorizationCode.deleteMany({
      where: {
        OR: [
          { usedAt: null, expiresAt: { lt: new Date(now) } },
          { usedAt: { not: null }, expiresAt: { lt: new Date(now - REFRESH_TOKEN_TTL_MS) } },
        ],
      },
    });
    return count;
  }
}
