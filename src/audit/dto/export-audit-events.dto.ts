import { IsISO8601 } from 'class-validator';

/** Query string of GET /v1/audit-events/export: the time range to export. */
export class ExportAuditEventsQuery {
  /** Entries at or after this instant. */
  @IsISO8601({ strict: true })
  from!: string;

  /** Entries before this instant (exclusive). */
  @IsISO8601({ strict: true })
  to!: string;
}
