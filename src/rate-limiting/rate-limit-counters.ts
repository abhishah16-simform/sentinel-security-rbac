import { Injectable } from '@nestjs/common';
import type { ThrottlerStorage } from '@nestjs/throttler';
import { PrismaService } from '../prisma/prisma.service';

/** The package doesn't export ThrottlerStorageRecord itself. */
type ThrottlerStorageRecord = Awaited<ReturnType<ThrottlerStorage['increment']>>;

interface HitsRow {
  readonly hits: number;
}

/**
 * Throttler storage in Postgres (ADR 0002: no Redis). The columns are timestamps without time zone
 * holding UTC, as Prisma writes them, so raw inserts convert explicitly. Fixed windows: each request bumps its
 * tracker's counter for the current window with one upsert. A tracker over the limit stays blocked
 * until its window ends, so blockDuration is not used.
 */
@Injectable()
export class RateLimitCounters implements ThrottlerStorage {
  constructor(private readonly prisma: PrismaService) {}

  async increment(key: string, ttl: number, limit: number): Promise<ThrottlerStorageRecord> {
    const now = Date.now();
    const windowStart = now - (now % ttl);
    const expiresAt = windowStart + ttl;
    const rows = await this.prisma.$queryRaw<HitsRow[]>`
      INSERT INTO rate_limit_counters ("key", "windowStart", "expiresAt", "hits")
      VALUES (
        ${key},
        ${new Date(windowStart)}::timestamptz AT TIME ZONE 'UTC',
        ${new Date(expiresAt)}::timestamptz AT TIME ZONE 'UTC',
        1
      )
      ON CONFLICT ("key", "windowStart") DO UPDATE SET "hits" = rate_limit_counters."hits" + 1
      RETURNING "hits"`;
    const totalHits = rows[0]?.hits ?? 1;
    const secondsLeft = Math.max(1, Math.ceil((expiresAt - now) / 1000));
    const isBlocked = totalHits > limit;
    return { totalHits, timeToExpire: secondsLeft, isBlocked, timeToBlockExpire: isBlocked ? secondsLeft : 0 };
  }

  /** Deletes counters whose window has ended. Run by the Scheduler. */
  async deleteExpired(): Promise<number> {
    const { count } = await this.prisma.rateLimitCounter.deleteMany({ where: { expiresAt: { lt: new Date() } } });
    return count;
  }
}
