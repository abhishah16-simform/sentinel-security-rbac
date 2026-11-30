import { AsyncLocalStorage } from 'node:async_hooks';
import type { AuditEventType } from './audit-event-types';

/** The longest user agent an entry keeps, in characters; longer ones are cut. */
export const MAX_USER_AGENT_LENGTH = 512;

type DeclaredState = 'pending' | 'written' | 'skipped';

/**
 * The event an @Auditable() route declares. The handler writes it at most once, through
 * AuditLog.recordDeclared, inside the transaction that makes the change.
 */
export class DeclaredAuditEvent {
  private state: DeclaredState = 'pending';

  constructor(readonly eventType: AuditEventType) {}

  /** True until the entry is written or skipped. */
  get pending(): boolean {
    return this.state === 'pending';
  }

  /** Marks the entry as written; throws if it already was, or was skipped. */
  claim(): void {
    this.leavePending('written');
  }

  /** Undoes claim() when the write failed, so the request can't look audited. */
  release(): void {
    if (this.state === 'written') this.state = 'pending';
  }

  /** Marks the request as having changed nothing, so it has no entry to write. */
  skip(): void {
    this.leavePending('skipped');
  }

  private leavePending(next: Exclude<DeclaredState, 'pending'>): void {
    if (this.state !== 'pending') throw new Error(`The declared ${this.eventType} audit entry was already ${this.state}`);
    this.state = next;
  }
}

/** Where an entry's request came from; every field is null outside a request. */
export interface AuditRequestFields {
  /**
   * Lowercase, as requestIdMiddleware makes it: Postgres returns uuid columns in lowercase, so a
   * mixed-case ID would read back differently from the text that was hashed.
   */
  readonly requestId: string | null;
  /** req.ip, which respects the trust proxy setting. */
  readonly ip: string | null;
  /** From auditUserAgent(). */
  readonly userAgent: string | null;
}

/** Who made the request being handled and from where, for the Audit Log. */
export interface AuditContext extends AuditRequestFields {
  /** The User in the verified access token, or null when the route has none. */
  readonly actorUserId: string | null;
  /** The event an @Auditable() route declares, or null on other routes. */
  readonly declared: DeclaredAuditEvent | null;
}

const storage = new AsyncLocalStorage<AuditContext>();

/** The audit context of the request being handled, or undefined outside one (the Scheduler, startup). */
export function currentAuditContext(): AuditContext | undefined {
  return storage.getStore();
}

/** Runs fn with the given audit context; AuditContextInterceptor calls it once per request. */
export function runWithAuditContext<T>(context: AuditContext, fn: () => T): T {
  return storage.run(context, fn);
}

/**
 * A user agent as an entry keeps it: control characters removed (Postgres text can't hold NUL)
 * and cut to MAX_USER_AGENT_LENGTH characters. It is cut by code point, never inside a surrogate
 * pair, so the stored text is exactly the text that was hashed.
 */
export function auditUserAgent(value: string | undefined): string | null {
  if (value === undefined) return null;
  // eslint-disable-next-line no-control-regex
  const cleaned = Array.from(value.replace(/[\u0000-\u001f\u007f]/g, '')).slice(0, MAX_USER_AGENT_LENGTH).join('');
  return cleaned === '' ? null : cleaned;
}
