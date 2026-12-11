import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { ExperimentVariant, type Assignment, type CreateExperimentRequest, type Experiment, type FunnelEvent } from '@funnel-lab/contracts';
import { bucket, compare, pickByWeight, sampleSizePerVariant, srm } from '@funnel-lab/stats';
import { z } from 'zod';
import type { Experiment as ExperimentRow } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';

const Variants = z.array(ExperimentVariant);
/** How long the public side may serve a cached "which test runs on this funnel" (start and stop clear it here). */
const RUNNING_TTL_MS = 10_000;

/**
 * A/B tests of the paywall copy (ADR-005).
 * - Assignment is a pure function of (visitor, experiment): no lookup, no write, same answer on every server.
 * - A visitor enters the test only when the paywall actually showed the variant (exposure event), not when they
 *   entered the funnel: visitors who never reached the paywall would only add noise to both arms.
 */
@Injectable()
export class ExperimentsService {
  private readonly running = new Map<string, { at: number; experiment: ExperimentRow | null }>();

  constructor(private readonly prisma: PrismaService) {}

  // ---- admin ----

  async list(workspaceId: string, funnelId: string): Promise<Experiment[]> {
    await this.funnel(workspaceId, funnelId);
    const rows = await this.prisma.experiment.findMany({ where: { funnelId }, orderBy: { createdAt: 'desc' } });
    return Promise.all(rows.map((row) => this.withResults(row)));
  }

  async create(workspaceId: string, funnelId: string, body: CreateExperimentRequest): Promise<Experiment> {
    await this.funnel(workspaceId, funnelId);
    const row = await this.prisma.experiment.create({ data: { funnelId, key: body.key, variants: body.variants, mde: body.mde } });
    return this.withResults(row);
  }

  /** draft → running. One running test per funnel: two tests on the same paywall would contaminate each other. */
  async start(workspaceId: string, funnelId: string, id: string): Promise<Experiment> {
    const funnel = await this.funnel(workspaceId, funnelId);
    if (funnel.publishedVersion === null) throw new ConflictException('Publish the funnel before starting a test');
    const row = await this.prisma.$transaction(async (tx) => {
      // The funnel row is the lock: two "start" clicks on two experiments cannot both see "nothing running".
      await tx.$queryRaw`SELECT id FROM "Funnel" WHERE id = ${funnelId}::uuid FOR UPDATE`;
      if (await tx.experiment.count({ where: { funnelId, status: 'running' } })) throw new ConflictException('Another test is already running on this funnel');
      const { count } = await tx.experiment.updateMany({ where: { id, funnelId, status: 'draft' }, data: { status: 'running', startedAt: new Date() } });
      if (count === 0) throw new ConflictException('Only a draft test can be started');
      return tx.experiment.findUniqueOrThrow({ where: { id } });
    });
    this.running.delete(funnelId);
    return this.withResults(row);
  }

  /** running → stopped. Final: a stopped test is never restarted (its weights and sample would be mixed). */
  async stop(workspaceId: string, funnelId: string, id: string): Promise<Experiment> {
    await this.funnel(workspaceId, funnelId);
    const { count } = await this.prisma.experiment.updateMany({ where: { id, funnelId, status: 'running' }, data: { status: 'stopped', stoppedAt: new Date() } });
    if (count === 0) throw new ConflictException('Only a running test can be stopped');
    this.running.delete(funnelId);
    return this.withResults(await this.prisma.experiment.findUniqueOrThrow({ where: { id } }));
  }

  // ---- public ----

  /** Which variant of the running test this visitor gets. Computed, not stored: the exposure event stores it. */
  async assign(funnelId: string, visitorId: string): Promise<Assignment> {
    const experiment = await this.runningFor(funnelId);
    if (!experiment) return { experiment: null };
    const variant = this.variantFor(experiment, visitorId);
    return { experiment: { id: experiment.id, variant: variant.key, copy: variant.copy } };
  }

  /**
   * Stores exposures from an accepted event batch. The server recomputes the variant: a forged event cannot put a
   * visitor into another arm or into a test that is not running. The first exposure wins (the visitor's arm never
   * changes anyway, and the time of the first one is when they entered the test).
   */
  async recordExposures(events: FunnelEvent[]) {
    const rows: { experimentId: string; visitorId: string; variant: string; assignedAt: Date }[] = [];
    for (const e of events) {
      if (e.name !== 'exposure') continue;
      const experiment = await this.runningFor(e.funnelId);
      if (!experiment || e.props?.['experiment'] !== experiment.id) continue;
      const variant = this.variantFor(experiment, e.visitorId);
      if (e.props['variant'] !== variant.key) continue;
      // A phone clock running fast must not put the exposure after a purchase the server stamps (it would not count).
      const assignedAt = new Date(Math.min(Date.parse(e.occurredAt), Date.now()));
      rows.push({ experimentId: experiment.id, visitorId: e.visitorId, variant: variant.key, assignedAt });
    }
    if (rows.length > 0) await this.prisma.assignment.createMany({ data: rows, skipDuplicates: true });
  }

  // ---- internals ----

  private variantFor(experiment: ExperimentRow, visitorId: string) {
    const variants = Variants.parse(experiment.variants);
    return variants[pickByWeight(bucket(visitorId, experiment.id), variants)]!;
  }

  /** Cached per process for a few seconds: every paywall view asks, and tests start and stop rarely. */
  private async runningFor(funnelId: string): Promise<ExperimentRow | null> {
    const cached = this.running.get(funnelId);
    if (cached && Date.now() - cached.at < RUNNING_TTL_MS) return cached.experiment;
    const experiment = await this.prisma.experiment.findFirst({ where: { funnelId, status: 'running' } });
    if (this.running.size > 10_000) this.running.clear(); // random funnel ids must not grow memory forever
    this.running.set(funnelId, { at: Date.now(), experiment });
    return experiment;
  }

  private async funnel(workspaceId: string, id: string) {
    const funnel = await this.prisma.funnel.findFirst({ where: { id, workspaceId }, select: { id: true, publishedVersion: true } });
    if (!funnel) throw new NotFoundException('Funnel not found');
    return funnel;
  }

  /**
   * Per arm: exposed visitors, and how many of them later started / completed a checkout of this funnel.
   * Purchases are the provider-confirmed checkouts (webhooks), the same number as in the funnel stats. Only checkouts
   * started while the test ran count: after a stop everyone sees the same copy again, so the results stay final.
   */
  private async withResults(row: ExperimentRow): Promise<Experiment> {
    const variants = Variants.parse(row.variants);
    const counts = await this.prisma.$queryRaw<{ variant: string; visitors: number; starts: number; purchases: number }[]>`
      SELECT a.variant,
             COUNT(*)::int AS visitors,
             COUNT(*) FILTER (WHERE EXISTS (
               SELECT 1 FROM "Checkout" c
               WHERE c."visitorId" = a."visitorId" AND c."funnelId" = ${row.funnelId}::uuid AND c."createdAt" >= a."assignedAt" AND c."createdAt" <= ${row.stoppedAt ?? new Date()}))::int AS starts,
             COUNT(*) FILTER (WHERE EXISTS (
               SELECT 1 FROM "Checkout" c
               WHERE c."visitorId" = a."visitorId" AND c."funnelId" = ${row.funnelId}::uuid AND c."createdAt" >= a."assignedAt" AND c."createdAt" <= ${row.stoppedAt ?? new Date()}
                 AND c.status = 'completed'))::int AS purchases
      FROM "Assignment" a
      WHERE a."experimentId" = ${row.id}::uuid
      GROUP BY a.variant`;
    const arms = variants.map((v) => {
      const c = counts.find((r) => r.variant === v.key);
      return { key: v.key, weight: v.weight, visitors: c?.visitors ?? 0, checkoutStarts: c?.starts ?? 0, purchases: c?.purchases ?? 0 };
    });
    const control = arms[0]!;
    const toArm = (a: (typeof arms)[number]) => ({ visitors: a.visitors, conversions: a.purchases });
    const baseline = control.visitors > 0 ? control.purchases / control.visitors : 0;
    const needed = sampleSizePerVariant(baseline, row.mde);
    return {
      id: row.id,
      key: row.key,
      status: row.status,
      variants,
      mde: row.mde,
      startedAt: row.startedAt?.toISOString() ?? null,
      stoppedAt: row.stoppedAt?.toISOString() ?? null,
      results: {
        variants: arms.map((a, i) => ({ ...a, vsControl: i === 0 ? null : compare(toArm(control), toArm(a)) })),
        srmPValue: srm(arms.map((a) => a.visitors), arms.map((a) => a.weight)).pValue,
        neededPerVariant: Number.isFinite(needed) ? needed : null,
      },
    };
  }
}
