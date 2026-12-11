import { Injectable } from '@nestjs/common';
import { FunnelConfig, type DailyStats } from '@funnel-lab/contracts';
import { PrismaService } from '../prisma/prisma.service';

const NAME = 'daily-funnel-stats';
/**
 * Events younger than this are left for the next run. `receivedAt` is stamped by the API process before the INSERT,
 * and the cutoff comes from the worker's clock: the lag covers a slow insert committing late and small clock skew
 * between the two processes.
 */
const LAG_MS = 2 * 60_000;
/** At most this much of the event stream per run, so a backlog is worked off in steps instead of one huge transaction. */
const MAX_WINDOW_MS = 6 * 3600_000;
const DAY_MS = 24 * 3600_000;

/**
 * Daily rollup (ADR-006): the trend chart reads one row per funnel, day and step instead of scanning raw events.
 *
 * Unique visitors do not add up (a visitor on Monday and Tuesday is one visitor in the week, two in the days), so the
 * rollup cannot just add new events to the old counts. Instead each run finds the (funnel, day) pairs that received
 * events since the watermark and recounts those days from raw events. Usually that is "today" for a few funnels;
 * a late event (an offline queue sent a day later) recounts its own day. Idempotent: running twice changes nothing.
 */
@Injectable()
export class RollupService {
  constructor(private readonly prisma: PrismaService) {}

  async run(lagMs = LAG_MS): Promise<{ days: number }> {
    return this.prisma.$transaction(async (tx) => {
      // The state row is the lock: a second worker running the same job at the same moment waits, then sees the new
      // watermark and has nothing left to do.
      // First run: start just before the oldest event, not at 1970 (that would be years of empty windows).
      await tx.$executeRaw`
        INSERT INTO "RollupState" (name, watermark)
        VALUES (${NAME}, COALESCE((SELECT MIN("receivedAt") FROM "Event"), ${new Date()}::timestamp) - interval '1 millisecond')
        ON CONFLICT DO NOTHING`;
      const [state] = await tx.$queryRaw<{ watermark: Date }[]>`SELECT watermark FROM "RollupState" WHERE name = ${NAME} FOR UPDATE`;
      const upTo = new Date(Math.min(Date.now() - lagMs, (state?.watermark.getTime() ?? 0) + MAX_WINDOW_MS));
      if (!state || state.watermark >= upTo) return { days: 0 };

      const touched = await tx.$queryRaw<{ funnelId: string; day: Date }[]>`
        SELECT DISTINCT "funnelId", "occurredAt"::date AS day
        FROM "Event"
        WHERE "receivedAt" > ${state.watermark} AND "receivedAt" <= ${upTo} AND name = 'step_view'`;
      if (touched.length > 0) {
        const funnels = touched.map((t) => t.funnelId);
        const days = touched.map((t) => t.day);
        // GROUPING SETS: per step, and per day across steps ("*" = visitors who saw any step that day).
        await tx.$executeRaw`
          INSERT INTO "DailyFunnelStat" ("funnelId", day, "stepId", views, "updatedAt")
          SELECT e."funnelId", e."occurredAt"::date, CASE WHEN GROUPING(e."stepId") = 1 THEN '*' ELSE e."stepId" END,
                 COUNT(DISTINCT e."visitorId")::int, ${new Date()}::timestamp
          FROM "Event" e
          JOIN unnest(${funnels}::uuid[], ${days}::date[]) AS t(funnel_id, day)
            ON e."funnelId" = t.funnel_id
           AND e."occurredAt" >= t.day AND e."occurredAt" < t.day + 1
          WHERE e.name = 'step_view' AND e."stepId" IS NOT NULL
          GROUP BY GROUPING SETS ((e."funnelId", e."occurredAt"::date, e."stepId"), (e."funnelId", e."occurredAt"::date))
          ON CONFLICT ("funnelId", day, "stepId") DO UPDATE SET views = EXCLUDED.views, "updatedAt" = EXCLUDED."updatedAt"`;
      }
      await tx.$executeRaw`UPDATE "RollupState" SET watermark = ${upTo} WHERE name = ${NAME}`;
      return { days: touched.length };
    }, { timeout: 30_000 });
  }

  /** The trend chart: visitors, paywall views (from the rollup) and confirmed purchases per UTC day, oldest first. */
  async daily(funnelId: string, publishedVersion: number, days: number): Promise<DailyStats> {
    const today = new Date(new Date().toISOString().slice(0, 10));
    const since = new Date(today.getTime() - (days - 1) * DAY_MS);
    const version = await this.prisma.funnelVersion.findUniqueOrThrow({ where: { funnelId_version: { funnelId, version: publishedVersion } } });
    const paywall = FunnelConfig.parse(version.config).steps.find((s) => s.type === 'paywall')?.id ?? '';
    const [rows, purchases] = await Promise.all([
      this.prisma.dailyFunnelStat.findMany({ where: { funnelId, day: { gte: since }, stepId: { in: ['*', paywall] } } }),
      this.prisma.$queryRaw<{ day: Date; n: number }[]>`
        SELECT "createdAt"::date AS day, COUNT(*)::int AS n FROM "Checkout"
        WHERE "funnelId" = ${funnelId}::uuid AND status = 'completed' AND "createdAt" >= ${since}
        GROUP BY 1`,
    ]);
    const iso = (d: Date) => d.toISOString().slice(0, 10);
    return Array.from({ length: days }, (_, i) => {
      const day = iso(new Date(since.getTime() + i * DAY_MS));
      const views = (stepId: string) => rows.find((r) => iso(r.day) === day && r.stepId === stepId)?.views ?? 0;
      return { day, visitors: views('*'), paywallViews: views(paywall), purchases: purchases.find((p) => iso(p.day) === day)?.n ?? 0 };
    });
  }
}
