import type { ScopedTransaction } from '../prisma/scoped-prisma';

/**
 * Whether the Tenant has the Application enabled (an Enablement that isn't disabled). Enablements are
 * Tenant-owned, so tx must be in that Tenant's context (ScopedPrisma.inTenant).
 */
export async function isApplicationEnabledIn(tx: ScopedTransaction, tenantId: string, applicationId: string): Promise<boolean> {
  const enablement = await tx.enablement.findUnique({
    where: { tenantId_applicationId: { tenantId, applicationId } },
    select: { disabledAt: true },
  });
  return enablement !== null && enablement.disabledAt === null;
}
