import { Injectable } from '@nestjs/common';
import { FunnelEvent, type EventBatch, type EventBatchResult } from '@funnel-lab/contracts';
import { ExperimentsService } from '../experiments/experiments.service';
import { PrismaService } from '../prisma/prisma.service';
import { PublicFunnelsService } from '../public/public-funnels.service';

const MAX_FUTURE_MS = 5 * 60_000; // client clocks drift; more than this is a broken clock or a forgery
const MAX_PAST_MS = 7 * 24 * 3600_000; // offline queues older than a week are not worth skewing stats for
// A real page sends events of one funnel version. More versions per batch means a forged batch that only costs lookups.
const MAX_VERSIONS_PER_BATCH = 3;
// A page shows one paywall: more exposures in one batch are a script trying to stuff an A/B arm.
const MAX_EXPOSURES_PER_BATCH = 2;

/**
 * Event ingestion: one INSERT per batch, idempotent by the client-generated id (ON CONFLICT DO NOTHING).
 * Events for unknown funnels, versions or steps are dropped, so the table only holds what the stats can explain.
 * The check costs nothing extra: the version config comes from the same immutable Redis key as the funnel pages.
 */
@Injectable()
export class EventsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly publicFunnels: PublicFunnelsService,
    private readonly experiments: ExperimentsService,
  ) {}

  async ingest({ events }: EventBatch): Promise<EventBatchResult> {
    const now = Date.now();
    const stepsByVersion = new Map<string, Set<string> | null>();
    const valid: FunnelEvent[] = [];

    for (const raw of events) {
      const parsed = FunnelEvent.safeParse(raw);
      if (!parsed.success) continue;
      const event = parsed.data;
      // Every event is about a step (the rollup groups by it); one without would be counted as "any step".
      if (event.stepId === undefined) continue;
      if (event.name === 'exposure' && valid.filter((e) => e.name === 'exposure').length >= MAX_EXPOSURES_PER_BATCH) continue;
      const at = Date.parse(event.occurredAt);
      if (at > now + MAX_FUTURE_MS || at < now - MAX_PAST_MS) continue;

      const key = `${event.funnelId}:${event.version}`;
      if (!stepsByVersion.has(key)) {
        if (stepsByVersion.size >= MAX_VERSIONS_PER_BATCH) continue;
        const { value } = await this.publicFunnels.versionConfig(event.funnelId, event.version);
        stepsByVersion.set(key, value ? new Set(value.steps.map((s) => s.id)) : null);
      }
      const steps = stepsByVersion.get(key);
      if (!steps || !steps.has(event.stepId)) continue;
      valid.push(event);
    }

    if (valid.length > 0) {
      await this.prisma.event.createMany({
        data: valid.map((e) => ({ ...e, occurredAt: new Date(e.occurredAt) })),
        skipDuplicates: true,
      });
      await this.experiments.recordExposures(valid);
    }
    return { accepted: valid.length, rejected: events.length - valid.length };
  }
}
