import { Controller, Get, Header, Query, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { AccessTokenGuard, CurrentClaims } from '../access-token/access-token.guard';
import type { AccessTokenClaims } from '../access-token/access-token.service';
import { PlatformAdminGuard, TenantAdminGuard } from '../access-token/admin.guards';
import { ActiveTenant } from '../tenancy/active-tenant.guard';
import type { ActiveTenantRef } from '../tenancy/tenancy.service';
import { AuditExport } from './audit-export.service';
import { AuditIntegrity, type IntegrityReport } from './audit-integrity.service';
import { type AuditEventPage, type AuditEventTypeView, AuditQuery } from './audit-query.service';
import { ExportAuditEventsQuery } from './dto/export-audit-events.dto';
import { ListAuditEventsQuery } from './dto/list-audit-events.dto';

interface EventTypeList {
  readonly items: readonly AuditEventTypeView[];
}

/** The Active Tenant's Audit Log, for its Tenant Admins. */
@Controller('audit-events')
@UseGuards(AccessTokenGuard, TenantAdminGuard)
export class AuditLogController {
  constructor(
    private readonly query: AuditQuery,
    private readonly integrity: AuditIntegrity,
    private readonly exporter: AuditExport,
  ) {}

  @Get()
  list(@ActiveTenant() active: ActiveTenantRef, @Query() filters: ListAuditEventsQuery): Promise<AuditEventPage> {
    return this.query.listForTenant(active.tenantId, filters);
  }

  /** Every event type, for the event type filter. */
  @Get('types')
  types(): EventTypeList {
    return { items: this.query.eventTypes() };
  }

  /** Walks the Tenant's hash chain and reports the first broken link, if any. */
  @Get('integrity')
  verify(@ActiveTenant() active: ActiveTenantRef): Promise<IntegrityReport> {
    return this.integrity.verifyChain(active.tenantId);
  }

  /**
   * The entries from from (inclusive) to to (exclusive) as CSV, oldest first, headed by the result
   * of a whole-chain integrity check made in the same snapshot. The export is itself recorded.
   */
  @Get('export')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Cache-Control', 'no-store')
  async export(
    @ActiveTenant() active: ActiveTenantRef,
    @CurrentClaims() claims: AccessTokenClaims,
    @Query() query: ExportAuditEventsQuery,
    @Res({ passthrough: true }) res: Response,
  ): Promise<string> {
    const file = await this.exporter.exportTenant(active.tenantId, claims.sub, query);
    res.attachment(file.filename);
    return file.csv;
  }
}

/** The platform audit chain, for Platform Admins only. */
@Controller('platform/audit-events')
@UseGuards(AccessTokenGuard, PlatformAdminGuard)
export class PlatformAuditLogController {
  constructor(
    private readonly query: AuditQuery,
    private readonly integrity: AuditIntegrity,
  ) {}

  @Get()
  list(@Query() filters: ListAuditEventsQuery): Promise<AuditEventPage> {
    return this.query.listPlatform(filters);
  }

  @Get('integrity')
  verify(): Promise<IntegrityReport> {
    return this.integrity.verifyChain(null);
  }
}
