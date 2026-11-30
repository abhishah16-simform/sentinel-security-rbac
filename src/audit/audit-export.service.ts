import { BadRequestException, Injectable } from '@nestjs/common';
import { type AuditEvent, Prisma } from '@prisma/client';
import { IdentityService, type UserProfile } from '../identity/identity.service';
import { ScopedPrisma, type ScopedTransaction } from '../prisma/scoped-prisma';
import { AUDIT_EVENT_TYPES, isAuditEventType } from './audit-event-types';
import { canonicalJson } from './audit-hash';
import { AuditIntegrity, type IntegrityReport } from './audit-integrity.service';
import { AuditLog } from './audit-log.service';
import type { ExportAuditEventsQuery } from './dto/export-audit-events.dto';

/** The most entries one export may hold; a wider range must be split. */
export const MAX_EXPORT_ENTRIES = 50_000;

const BATCH_SIZE = 1_000;
const EXPORT_TIMEOUT_MS = 120_000;

/**
 * The columns, in order. The ones marked "hashed" are exactly the fields a chained entry's hash
 * covers, so an auditor can recompute hash = SHA-256(prevHash || canonical JSON of those fields).
 */
const COLUMNS = [
  'occurredAt', // hashed, as createdAt
  'id', // hashed
  'tenantId', // hashed
  'seq', // hashed
  'eventType', // hashed
  'eventLabel',
  'actorUserId', // hashed
  'actorEmail',
  'targetType', // hashed
  'targetId', // hashed
  'targetEmail',
  'applicationId', // hashed
  'payload', // hashed, as canonical JSON
  'requestId', // hashed when set
  'ip', // hashed when set
  'userAgent', // hashed when set
  'prevHash',
  'hash',
] as const;

export interface AuditExportFile {
  readonly filename: string;
  readonly csv: string;
}

/**
 * Text a spreadsheet would read as a formula (CSV injection), plus text already starting with ',
 * so the escape stays reversible: removing one leading ' from any text cell gives the stored value.
 */
const ESCAPED_START = /^[=+\-@\t\r']/;

/** One CSV field: escaped text gets a leading ', and fields with , " or line breaks are quoted. */
function csvField(value: string | number | null): string {
  if (value === null) return '';
  let text = String(value);
  if (typeof value === 'string' && ESCAPED_START.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function csvRow(fields: readonly (string | number | null)[]): string {
  return `${fields.map(csvField).join(',')}\r\n`;
}

/**
 * Comment lines (starting with #) before the header row, describing the export and the integrity
 * check. Written raw rather than as quoted fields, so tools that skip # lines (pandas comment='#',
 * Python's csv after filtering) see them as comments.
 */
function preamble(tenantId: string, from: Date, to: Date, entryCount: number, report: IntegrityReport): string {
  const broken = report.firstBrokenLink;
  const lines = [
    'Sentinel Audit Log export',
    `Tenant: ${tenantId}`,
    `Range: ${from.toISOString()} (inclusive) to ${to.toISOString()} (exclusive)`,
    `Entries: ${entryCount}, oldest first`,
    `Hash-chain integrity: ${report.intact ? 'INTACT' : 'BROKEN'} (whole chain checked ${report.checkedAt} in the same database snapshot as these rows)`,
    `Chained entries checked: ${report.checkedEntries}; chain head: entry ${report.headSeq}, hash ${report.headHash}`,
    broken
      ? `First broken link: entry ${broken.seq} (${broken.problem}): ${broken.detail}`
      : 'First broken link: none',
    'Entries without seq are Access Checks, which are not chained.',
    "hash = SHA-256(prevHash || canonical JSON of the hashed fields: id tenantId seq eventType actorUserId targetType targetId applicationId payload createdAt=occurredAt, plus requestId ip userAgent only when they are not empty)",
    "Text cells starting with = + - @ ' a tab or a carriage return get one extra leading ' so spreadsheets don't run them as formulas: remove it to get the stored value",
    'actorEmail and targetEmail are looked up at export time; all other columns are as stored',
  ];
  return lines.map((line) => `# ${line.replace(/[\r\n]+/g, ' ')}\r\n`).join('');
}

function emailOf(id: string | null, profiles: ReadonlyMap<string, UserProfile>): string | null {
  return id === null ? null : (profiles.get(id)?.email ?? null);
}

/** A filename-safe UTC instant, such as 20260101T000000Z. */
function stamp(date: Date): string {
  return date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
}

/** Exports a Tenant's Audit Log for a time range as CSV, with the result of a hash-chain integrity check. */
@Injectable()
export class AuditExport {
  constructor(
    private readonly scoped: ScopedPrisma,
    private readonly integrity: AuditIntegrity,
    private readonly identity: IdentityService,
    private readonly audit: AuditLog,
  ) {}

  async exportTenant(tenantId: string, actorUserId: string, query: ExportAuditEventsQuery): Promise<AuditExportFile> {
    const from = new Date(query.from);
    const to = new Date(query.to);
    if (from >= to) throw new BadRequestException('from must be earlier than to');

    // One REPEATABLE READ snapshot for the check and the rows, so the result describes exactly them.
    const { body, entryCount, report } = await this.scoped.inTenant(
      tenantId,
      async (tx) => {
        const where: Prisma.AuditEventWhereInput = { tenantId, createdAt: { gte: from, lt: to } };
        const count = await tx.auditEvent.count({ where });
        if (count > MAX_EXPORT_ENTRIES) {
          throw new BadRequestException(
            `The range holds ${count} entries; export at most ${MAX_EXPORT_ENTRIES} at a time by narrowing it`,
          );
        }
        const integrity = await this.integrity.verifyChainIn(tx, tenantId);
        return { body: await this.csvBody(tx, where), entryCount: count, report: integrity };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: EXPORT_TIMEOUT_MS },
    );

    await this.audit.record({
      tenantId,
      eventType: 'audit.exported',
      actorUserId,
      target: { type: 'tenant', id: tenantId },
      payload: { from: from.toISOString(), to: to.toISOString(), entries: entryCount, intact: report.intact },
    });

    return {
      filename: `audit-log-${stamp(from)}-${stamp(to)}.csv`,
      csv: preamble(tenantId, from, to, entryCount, report) + csvRow(COLUMNS) + body,
    };
  }

  /** The CSV data rows, oldest first, read in keyset batches. */
  private async csvBody(tx: ScopedTransaction, where: Prisma.AuditEventWhereInput): Promise<string> {
    const chunks: string[] = [];
    let after: AuditEvent | undefined;
    for (;;) {
      const batch = await tx.auditEvent.findMany({
        where: after
          ? { AND: [where, { OR: [{ createdAt: { gt: after.createdAt } }, { createdAt: after.createdAt, id: { gt: after.id } }] }] }
          : where,
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        take: BATCH_SIZE,
      });
      chunks.push(await this.toCsv(batch));
      after = batch.at(-1);
      if (batch.length < BATCH_SIZE) return chunks.join('');
    }
  }

  private async toCsv(events: readonly AuditEvent[]): Promise<string> {
    const userIds = new Set<string>();
    for (const event of events) {
      if (event.actorUserId) userIds.add(event.actorUserId);
      if (event.targetType === 'user' && event.targetId) userIds.add(event.targetId);
    }
    const profiles = new Map((await this.identity.findProfiles([...userIds])).map((p) => [p.id, p]));
    return events
      .map((event) =>
        csvRow([
          event.createdAt.toISOString(),
          event.id,
          event.tenantId,
          event.seq,
          event.eventType,
          isAuditEventType(event.eventType) ? AUDIT_EVENT_TYPES[event.eventType] : event.eventType,
          event.actorUserId,
          emailOf(event.actorUserId, profiles),
          event.targetType,
          event.targetId,
          event.targetType === 'user' ? emailOf(event.targetId, profiles) : null,
          event.applicationId,
          canonicalJson(event.payload),
          event.requestId,
          event.ip,
          event.userAgent,
          event.prevHash,
          event.hash,
        ]),
      )
      .join('');
  }
}
