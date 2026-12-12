import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import {
  ExperimentCondition,
  ExperimentVariant,
  FunnelDraft,
  firstStepSignature,
  nextStepId,
  type AssignRequest,
  type Assignment,
  type CreateExperimentRequest,
  type Experiment,
  type ExperimentSummary,
  type FunnelConfig,
  type UpdateExperimentRequest,
} from '@funnel-lab/contracts';
import { bucket, compare, compareRevenue, hash32, pickByWeight, revenueSampleSize, sampleSizePerVariant, srm } from '@funnel-lab/stats';
import { z } from 'zod';
import type { Experiment as ExperimentRow } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { PublicFunnelsService } from '../public/public-funnels.service';

const Variants = z.array(ExperimentVariant);
/** Revenue is compared once each group has this many payments (see `results`). */
const MIN_PAYERS = 5;
const Conditions = z.array(ExperimentCondition);
/**
 * How long the public side may serve a cached "which tests are active on this funnel". A change clears it in the API
 * process that made it; other processes see it within this time (a pause can admit visitors for up to 10 s more).
 */
const RUNNING_TTL_MS = 10_000;

type FunnelRef = { id: string; name: string; slug: string; publishedVersion: number | null };
type FirstStep = FunnelConfig['steps'][number];
/**
 * Tests that matter to the entry funnel: the running one admits new visitors; paused ones still route their
 * participants; an ended one with a winner sends everyone to the winner's funnel.
 */
type Active = { running: ExperimentRow | null; paused: boolean; shipped: ExperimentRow | null };

/**
 * A/B tests between funnels (ADR-005, revised).
 * - The test belongs to its entry funnel (group A). After the first step, the entry funnel asks `assign`; a visitor
 *   who matches the conditions and falls into the traffic share gets a group by weight, stored once (the unit of
 *   analysis). Groups B–D continue in their own funnel from the step after the shared first step.
 * - The group is a pure function of (visitor, test), so a retry or a second server gives the same answer.
 * - New groups or shares after a start would mix two samples in one result: they begin a new run instead (the earlier
 *   run and its results are kept in ExperimentRun). Traffic share and conditions change within a run.
 * - Ending a test freezes its results; with a winner B–D, everyone who answers the first step goes to that funnel.
 */
@Injectable()
export class ExperimentsService {
  private readonly active = new Map<string, { at: number; value: Active }>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly publicFunnels: PublicFunnelsService,
  ) {}

  // ---- admin ----

  async list(workspaceId: string): Promise<ExperimentSummary[]> {
    const [rows, funnels] = await Promise.all([
      this.prisma.experiment.findMany({ where: { funnel: { workspaceId } }, orderBy: { createdAt: 'desc' } }),
      this.funnels(workspaceId),
    ]);
    // Participants of each test's current run (earlier runs show on the test's page).
    const counts = rows.length
      ? await this.prisma.assignment.groupBy({ by: ['experimentId', 'run'], where: { experimentId: { in: rows.map((r) => r.id) } }, _count: true })
      : [];
    const participants = (row: ExperimentRow) => counts.find((c) => c.experimentId === row.id && c.run === row.run)?._count ?? 0;
    return Promise.all(rows.map((row) => this.summary(row, funnels, participants(row))));
  }

  async get(workspaceId: string, id: string): Promise<Experiment> {
    return this.detail(workspaceId, await this.row(workspaceId, id));
  }

  async create(workspaceId: string, body: CreateExperimentRequest): Promise<Experiment> {
    await this.checkFunnels(workspaceId, body);
    const row = await this.prisma.experiment.create({
      data: { funnelId: body.variants[0]!.funnelId, name: body.name, traffic: body.traffic, variants: body.variants, conditions: body.conditions, mde: body.mde, metric: body.metric },
    });
    return this.detail(workspaceId, row);
  }

  /** Draft and paused: anything (new groups of a started test begin a new run). Running: pause first. Ended: final. */
  async update(workspaceId: string, id: string, body: UpdateExperimentRequest): Promise<Experiment> {
    const current = await this.row(workspaceId, id);
    if (current.status === 'running') throw new ConflictException('Pause the test to edit it');
    if (current.status === 'ended') throw new ConflictException('The test has ended: its settings are final');
    await this.checkFunnels(workspaceId, body);
    const data = { funnelId: body.variants[0]!.funnelId, name: body.name, traffic: body.traffic, variants: body.variants, conditions: body.conditions, mde: body.mde, metric: body.metric };
    // New groups or shares after a start: the old participants were split the old way, so mixing them in would bias
    // the comparison. A new run begins instead (a draft again); the old run's settings are archived with its results.
    await this.prisma.$transaction(async (tx) => {
      // Decided on the row as it is now, locked: a start (and pause) since the read above changes what this edit means.
      const fresh = (await tx.$queryRaw<ExperimentRow[]>`SELECT * FROM "Experiment" WHERE id = ${id}::uuid FOR UPDATE`)[0];
      if (!fresh || fresh.status === 'running') throw new ConflictException('Pause the test to edit it');
      if (fresh.status === 'ended') throw new ConflictException('The test has ended: its settings are final');
      const regrouped = JSON.stringify(Variants.parse(fresh.variants)) !== JSON.stringify(body.variants);
      const restart = regrouped && fresh.startedAt !== null;
      // Switching to whichever metric looks best after the start makes chance results look real: a new run only.
      if (fresh.startedAt !== null && !restart && body.metric !== fresh.metric) {
        throw new ConflictException('The metric is chosen before the start: change the groups to begin a new run, or create a new test');
      }
      if (restart) {
        await tx.experimentRun.create({
          data: { experimentId: id, run: fresh.run, variants: fresh.variants as object, traffic: fresh.traffic, conditions: fresh.conditions as object, startedAt: fresh.startedAt!, endedAt: new Date() },
        });
      }
      await tx.experiment.update({ where: { id }, data: restart ? { ...data, status: 'draft', startedAt: null, run: fresh.run + 1 } : data });
    });
    this.forget(current.funnelId, body.variants[0]!.funnelId);
    return this.get(workspaceId, id);
  }

  /** draft or paused → running. One running test per entry funnel: two would fight over the same visitors. */
  async start(workspaceId: string, id: string): Promise<Experiment> {
    const current = await this.row(workspaceId, id);
    if (current.status === 'running') throw new ConflictException('The test is already running');
    const row = await this.prisma.$transaction(async (tx) => {
      // The entry funnel row is the lock: two "start" clicks on two tests cannot both see "nothing running".
      await tx.$queryRaw`SELECT id FROM "Funnel" WHERE id = ${current.funnelId}::uuid FOR UPDATE`;
      // The test row too, re-read under the lock: an edit saved after the read above must not start unchecked.
      const fresh = (await tx.$queryRaw<ExperimentRow[]>`SELECT * FROM "Experiment" WHERE id = ${id}::uuid FOR UPDATE`)[0];
      if (!fresh || fresh.funnelId !== current.funnelId) throw new ConflictException('The test changed meanwhile; reload and try again');
      await this.checkReady(workspaceId, fresh);
      const other = await tx.experiment.findFirst({
        where: { funnelId: current.funnelId, id: { not: id }, OR: [{ status: 'running' }, { status: 'ended', winner: { not: null } }] },
        select: { name: true, status: true },
      });
      if (other?.status === 'running') throw new ConflictException(`"${other.name}" is already running on this entry funnel`);
      if (other) throw new ConflictException(`"${other.name}" sends this funnel's traffic to its winner: stop that first`);
      const { count } = await tx.experiment.updateMany({
        where: { id, status: { in: ['draft', 'paused'] } },
        data: { status: 'running', startedAt: fresh.startedAt ?? new Date() }, // fresh: a restart may have cleared it
      });
      if (count === 0) throw new ConflictException('The test changed meanwhile; reload and try again');
      return tx.experiment.findUniqueOrThrow({ where: { id } });
    });
    this.forget(row.funnelId);
    return this.detail(workspaceId, row);
  }

  /** running → paused. New visitors stay in the entry funnel; those already in the test keep their group. */
  async pause(workspaceId: string, id: string): Promise<Experiment> {
    const current = await this.row(workspaceId, id);
    const { count } = await this.prisma.experiment.updateMany({ where: { id, status: 'running' }, data: { status: 'paused' } });
    if (count === 0) throw new ConflictException('Only a running test can be paused');
    this.forget(current.funnelId);
    return this.get(workspaceId, id);
  }

  /**
   * running / paused → ended; on an ended test, changes the winner. `winner` "A" keeps the entry funnel; B–D sends
   * everyone who answers the first step to that group's funnel (shipping it without copying its steps into A).
   */
  async end(workspaceId: string, id: string, winner: string): Promise<Experiment> {
    const current = await this.row(workspaceId, id);
    await this.prisma.$transaction(async (tx) => {
      // Same lock as start(): shipping and starting another test on this entry funnel must not both win.
      await tx.$queryRaw`SELECT id FROM "Funnel" WHERE id = ${current.funnelId}::uuid FOR UPDATE`;
      // The test row as it is now, locked: an edit saved meanwhile may have begun a new run with other groups.
      const fresh = (await tx.$queryRaw<ExperimentRow[]>`SELECT * FROM "Experiment" WHERE id = ${id}::uuid FOR UPDATE`)[0];
      if (!fresh || fresh.funnelId !== current.funnelId) throw new ConflictException('The test changed meanwhile; reload and try again');
      if (fresh.status === 'draft') throw new ConflictException('The test has not started: delete it instead');
      const variants = Variants.parse(fresh.variants);
      const group = variants.find((v) => v.key === winner);
      if (!group) throw new BadRequestException(`The test has no group ${winner}`);
      if (winner !== 'A') {
        // Only the entry funnel and the winner matter now: a losing group's funnel may have moved on.
        await this.checkReady(workspaceId, { ...fresh, variants: [variants[0]!, group] });
        const other = await tx.experiment.findFirst({
          where: { funnelId: current.funnelId, id: { not: id }, OR: [{ status: 'running' }, { status: 'ended', winner: { not: null } }] },
          select: { name: true },
        });
        if (other) throw new ConflictException(`"${other.name}" already controls this funnel's traffic`);
      }
      await tx.experiment.update({
        where: { id },
        data: { status: 'ended', winner: winner === 'A' ? null : winner, endedAt: fresh.endedAt ?? new Date() },
      });
    });
    this.forget(current.funnelId);
    return this.get(workspaceId, id);
  }

  async remove(workspaceId: string, id: string): Promise<void> {
    const current = await this.row(workspaceId, id);
    const { count } = await this.prisma.experiment.deleteMany({ where: { id, status: { not: 'running' } } });
    if (count === 0) throw new ConflictException('Pause the test before deleting it');
    this.forget(current.funnelId);
  }

  // ---- public ----

  /** Cheap check the entry funnel makes on its first step: is there anything to ask `assign` about? */
  async isRunning(funnelId: string) {
    const { running, paused, shipped } = await this.activeFor(funnelId);
    return { running: running !== null || paused || shipped !== null };
  }

  /**
   * The visitor's group, decided once and stored. A visitor already in the test keeps their group even if the
   * conditions or the traffic share changed since. `country` comes from the hosting platform, never from the body.
   */
  async assign(body: AssignRequest, country: string | null): Promise<Assignment> {
    const { running, paused, shipped } = await this.activeFor(body.funnelId);
    if (!running && !paused && !shipped) return { experiment: null };
    if (!body.participate) return this.shipTo(shipped, body.answer); // no analytics consent: only the shipped route
    // A participant keeps their group while the test is running or paused: they started in that funnel. Only the
    // current run counts (a participant of an earlier run is a new visitor to this one).
    const stored = (
      await this.prisma.assignment.findMany({
        where: { visitorId: body.visitorId, experiment: { funnelId: body.funnelId, status: { in: ['running', 'paused'] } } },
        include: { experiment: true },
        orderBy: { assignedAt: 'desc' },
        take: 5,
      })
    ).find((a) => a.run === a.experiment.run);
    if (!stored && !running && shipped) return this.shipTo(shipped, body.answer);
    const experiment = stored?.experiment ?? running;
    if (!experiment) return { experiment: null }; // only paused tests, and this visitor is not in them
    const variants = Variants.parse(experiment.variants);
    let key = stored?.variant;
    if (!key) {
      if (!this.matches(Conditions.parse(experiment.conditions), body, country)) return { experiment: null };
      // Its own hash, so who takes part does not correlate with which group they get.
      if (bucket(body.visitorId, `${experiment.id}:traffic`) >= experiment.traffic * 100) return { experiment: null };
      key = variants[pickByWeight(bucket(body.visitorId, experiment.id), variants)]!.key;
    }
    const variant = variants.find((v) => v.key === key);
    if (!variant) return { experiment: null };
    // Where a B–D visitor continues. Resolved before storing: a group that cannot be reached must not count anyone.
    const next = variant.key === 'A' ? null : await this.continuation(variant.funnelId, body.answer);
    if (variant.key !== 'A' && !next) return { experiment: null };
    if (!stored) {
      // Stored only if the test is still running with the groups this choice was made from: the row above may come
      // from a cache (up to 10 s old, per process), and a pause + new groups restart the test with a clean sample.
      const inserted = await this.prisma.$executeRaw`
        INSERT INTO "Assignment" ("experimentId", "run", "visitorId", "variant", "assignedAt")
        SELECT ${experiment.id}::uuid, ${experiment.run}, ${body.visitorId}::uuid, ${variant.key}, (${new Date().toISOString()}::timestamptz AT TIME ZONE 'UTC')
        -- assignedAt from this process's clock, like checkout times, which results compare it with
        WHERE EXISTS (SELECT 1 FROM "Experiment" WHERE id = ${experiment.id}::uuid AND status = 'running' AND run = ${experiment.run} AND variants = ${JSON.stringify(variants)}::jsonb)
        ON CONFLICT DO NOTHING`;
      if (inserted === 0) {
        // Either a parallel request stored this visitor first (keep that group), or the test changed: not in it.
        const existing = await this.prisma.assignment.findUnique({
          where: { experimentId_visitorId_run: { experimentId: experiment.id, visitorId: body.visitorId, run: experiment.run } },
        });
        if (existing?.variant !== variant.key) return { experiment: null };
      }
    }
    return { experiment: { id: experiment.id, variant: variant.key, next } };
  }

  // ---- internals ----

  /** The test is over and its winner ships: everyone goes there, and nobody is counted any more. */
  private async shipTo(shipped: ExperimentRow | null, answer: string[]): Promise<Assignment> {
    const winner = shipped && Variants.parse(shipped.variants).find((v) => v.key === shipped.winner);
    const next = winner ? await this.continuation(winner.funnelId, answer) : null;
    return next ? { experiment: { id: shipped!.id, variant: winner!.key, next } } : { experiment: null };
  }

  private matches(conditions: ExperimentCondition[], body: AssignRequest, country: string | null) {
    return conditions.every((c) => {
      if (c.type === 'utm') return (body.utm[c.param] ?? '').toLowerCase() === c.value.toLowerCase();
      if (c.type === 'country') return country !== null && c.countries.includes(country);
      return body.answer.some((a) => c.optionIds.includes(a));
    });
  }

  private async continuation(funnelId: string, answer: string[]): Promise<NonNullable<Assignment['experiment']>['next']> {
    const funnel = await this.prisma.funnel.findUnique({ where: { id: funnelId }, select: { slug: true, publishedVersion: true, workspace: { select: { slug: true } } } });
    if (!funnel?.publishedVersion) return null;
    const { value: config } = await this.publicFunnels.versionConfig(funnelId, funnel.publishedVersion);
    const first = config?.steps[0];
    const stepId = config && first ? nextStepId(config, first.id, answer) : null;
    if (!stepId) return null;
    return { funnelId, workspace: funnel.workspace.slug, slug: funnel.slug, version: funnel.publishedVersion, stepId };
  }

  /**
   * Before a start: every group's funnel is published and opens with the entry funnel's first step (same id, type and
   * options), so a visitor can answer it in one funnel and continue in another; answer conditions name real options.
   */
  private async checkReady(workspaceId: string, row: ExperimentRow) {
    const variants = Variants.parse(row.variants);
    const funnels = await this.funnels(workspaceId);
    let entry: FirstStep | undefined;
    for (const v of variants) {
      const funnel = funnels.get(v.funnelId);
      if (!funnel) throw new ConflictException(`Group ${v.key}: the funnel no longer exists`);
      if (!funnel.publishedVersion) throw new ConflictException(`Group ${v.key}: publish "${funnel.name}" first`);
      const { value: config } = await this.publicFunnels.versionConfig(funnel.id, funnel.publishedVersion);
      const first = config?.steps[0];
      if (!config || !first || first.type === 'paywall') throw new ConflictException(`Group ${v.key}: "${funnel.name}" needs a step before the paywall`);
      if (!entry) entry = first;
      else if (firstStepSignature(config) !== firstStepSignature({ steps: [entry] })) {
        throw new ConflictException(`Group ${v.key}: "${funnel.name}" must start with the same first step as the entry funnel (same id, type and options)`);
      }
    }
    const answer = Conditions.parse(row.conditions).find((c) => c.type === 'answer');
    if (answer && entry) {
      const options = 'options' in entry ? entry.options.map((o) => o.id) : [];
      if (answer.optionIds.some((o) => !options.includes(o))) throw new ConflictException('The answer condition names options the first step does not have');
    }
    // Answers leave the browser only for choice steps: an email first step would send the address to the API.
    if (entry && entry.type !== 'single' && entry.type !== 'multi' && entry.type !== 'info') {
      throw new ConflictException('The entry funnel must start with a question or an info step');
    }
  }

  private async checkFunnels(workspaceId: string, body: CreateExperimentRequest) {
    const funnels = await this.funnels(workspaceId);
    if (body.variants.some((v) => !funnels.has(v.funnelId))) throw new BadRequestException('Every group needs a funnel of this workspace');
  }

  private async funnels(workspaceId: string): Promise<Map<string, FunnelRef>> {
    const rows = await this.prisma.funnel.findMany({ where: { workspaceId }, select: { id: true, name: true, slug: true, publishedVersion: true } });
    return new Map(rows.map((f) => [f.id, f]));
  }

  private async row(workspaceId: string, id: string) {
    const row = await this.prisma.experiment.findFirst({ where: { id, funnel: { workspaceId } } });
    if (!row) throw new NotFoundException('Test not found');
    return row;
  }

  private forget(...funnelIds: string[]) {
    funnelIds.forEach((id) => this.active.delete(id));
  }

  /** Cached per process for a few seconds: every entry funnel visit asks, and tests change rarely. */
  private async activeFor(funnelId: string): Promise<Active> {
    const cached = this.active.get(funnelId);
    if (cached && Date.now() - cached.at < RUNNING_TTL_MS) return cached.value;
    const [running, paused, shipped] = await Promise.all([
      this.prisma.experiment.findFirst({ where: { funnelId, status: 'running' } }),
      this.prisma.experiment.count({ where: { funnelId, status: 'paused' } }),
      this.prisma.experiment.findFirst({ where: { funnelId, status: 'ended', winner: { not: null } } }),
    ]);
    if (this.active.size > 10_000) this.active.clear(); // random funnel ids must not grow memory forever
    const value = { running, paused: paused > 0, shipped };
    this.active.set(funnelId, { at: Date.now(), value });
    return value;
  }

  private async summary(row: ExperimentRow, funnels: Map<string, FunnelRef>, participants: number): Promise<ExperimentSummary> {
    return {
      id: row.id,
      name: row.name,
      status: row.status,
      traffic: row.traffic,
      variants: Variants.parse(row.variants).map((v) => ({ ...v, funnel: funnels.get(v.funnelId) ?? null })),
      conditions: Conditions.parse(row.conditions),
      mde: row.mde,
      metric: row.metric,
      participants,
      createdAt: row.createdAt.toISOString(),
      startedAt: row.startedAt?.toISOString() ?? null,
      run: row.run,
      winner: row.winner,
      endedAt: row.endedAt?.toISOString() ?? null,
      entryStep: await this.entryStep(funnels.get(row.funnelId)),
    };
  }

  /** The entry funnel's first step (live version, else the draft; both cached): what an answer condition can name. */
  private async entryStep(funnel: FunnelRef | undefined): Promise<Experiment['entryStep']> {
    if (!funnel) return null;
    let first: FirstStep | undefined;
    if (funnel.publishedVersion) first = (await this.publicFunnels.versionConfig(funnel.id, funnel.publishedVersion)).value?.steps[0];
    if (!first) {
      const row = await this.prisma.funnel.findUnique({ where: { id: funnel.id }, select: { draft: true } });
      first = FunnelDraft.safeParse(row?.draft).data?.steps[0];
    }
    if (!first) return null;
    return { id: first.id, title: first.title, options: 'options' in first ? first.options.map((o) => ({ id: o.id, label: o.label })) : [] };
  }

  /**
   * Per group: assigned visitors, and how many of them later started / completed a checkout in any funnel of the
   * test. Purchases are provider-confirmed checkouts (webhooks), the same number as in the funnel stats.
   */
  private async detail(workspaceId: string, row: ExperimentRow): Promise<Experiment> {
    const funnels = await this.funnels(workspaceId);
    const results = await this.results(row, row.run, Variants.parse(row.variants), row.status === 'ended' ? row.endedAt : null);
    const runs = await this.prisma.experimentRun.findMany({ where: { experimentId: row.id }, orderBy: { run: 'desc' } });
    const history = await Promise.all(
      runs.map(async (r) => {
        const variants = Variants.parse(r.variants);
        return {
          run: r.run,
          startedAt: r.startedAt.toISOString(),
          endedAt: r.endedAt.toISOString(),
          traffic: r.traffic,
          variants: variants.map((v) => ({ ...v, funnel: funnels.get(v.funnelId) ?? null })),
          results: await this.results(row, r.run, variants, r.endedAt),
        };
      }),
    );
    const participants = results.variants.reduce((sum, v) => sum + v.visitors, 0);
    return { ...(await this.summary(row, funnels, participants)), results, history };
  }

  /**
   * One run's numbers per group: assigned visitors; how many of them later started a checkout in any funnel of the
   * run; and their first completed checkout: subscribed (provider-confirmed, the same number as in the funnel stats),
   * with a trial or not, charged or not, and its plan's price. There is no payment history yet, so "paid" means a plan
   * without a trial (charged at checkout) or a trial that turned active (`firstChargedAt`, before `until`; a later
   * cancel does not undo it), and revenue is that first payment.
   * Checkouts after `until` (the run's or the test's end) do not count: once a winner ships, group A's visitors buy in
   * the winner's funnel, and a later run's purchases belong to that run.
   */
  private async results(row: ExperimentRow, run: number, variants: ExperimentVariant[], until: Date | null): Promise<Experiment['results']> {
    const funnelIds = variants.map((v) => v.funnelId);
    const end = until?.toISOString() ?? 'infinity';
    const [counts, purchases] = await Promise.all([
      this.prisma.$queryRaw<{ variant: string; visitors: number; starts: number }[]>`
        SELECT a.variant,
               COUNT(*)::int AS visitors,
               COUNT(*) FILTER (WHERE EXISTS (
                 SELECT 1 FROM "Checkout" c
                 WHERE c."visitorId" = a."visitorId" AND c."funnelId" = ANY(${funnelIds}::uuid[]) AND c."createdAt" >= a."assignedAt"
                   AND c."createdAt" < (${end}::timestamptz AT TIME ZONE 'UTC')))::int AS starts
        FROM "Assignment" a
        WHERE a."experimentId" = ${row.id}::uuid AND a.run = ${run}
        GROUP BY a.variant`,
      // Each participant's first completed checkout, grouped by what was bought: a few rows, however many visitors.
      this.prisma.$queryRaw<{ variant: string; funnelId: string; version: number; planId: string; converted: boolean; n: number }[]>`
        SELECT a.variant, c."funnelId", c.version, c."planId",
               COALESCE(s."firstChargedAt" < (${end}::timestamptz AT TIME ZONE 'UTC'), false) AS converted, COUNT(*)::int AS n
        FROM "Assignment" a
        JOIN LATERAL (
          SELECT c.id, c."funnelId", c.version, c."planId" FROM "Checkout" c
          WHERE c."visitorId" = a."visitorId" AND c."funnelId" = ANY(${funnelIds}::uuid[]) AND c."createdAt" >= a."assignedAt"
            AND c."createdAt" < (${end}::timestamptz AT TIME ZONE 'UTC') AND c.status = 'completed'
          ORDER BY c."createdAt" LIMIT 1
        ) c ON true
        LEFT JOIN "Subscription" s ON s."checkoutId" = c.id
        WHERE a."experimentId" = ${row.id}::uuid AND a.run = ${run}
        GROUP BY 1, 2, 3, 4, 5`,
    ]);

    // The plan of each purchase, from the funnel version it was bought in (cached, immutable).
    const plans = new Map<string, { priceCents: number; currency: string; trialDays: number } | null>();
    for (const p of purchases) {
      const k = `${p.funnelId}:${p.version}:${p.planId}`;
      if (plans.has(k)) continue;
      const { value: config } = await this.publicFunnels.versionConfig(p.funnelId, p.version);
      const plan = config?.steps.flatMap((st) => (st.type === 'paywall' ? st.plans : [])).find((pl) => pl.id === p.planId);
      plans.set(k, plan ?? null);
    }
    const currencies = new Set<string>();

    const arms = variants.map((v) => {
      const c = counts.find((r) => r.variant === v.key);
      let bought = 0;
      let trials = 0;
      let paid = 0;
      const values: number[] = []; // revenue of each paying participant, for the bootstrap
      for (const p of purchases.filter((r) => r.variant === v.key)) {
        const plan = plans.get(`${p.funnelId}:${p.version}:${p.planId}`);
        bought += p.n;
        if (!plan) continue; // a plan the version does not have: subscribed, but trial and price unknown
        const trial = plan.trialDays > 0;
        if (trial) trials += p.n;
        if (!trial || p.converted) {
          paid += p.n;
          currencies.add(plan.currency);
          for (let i = 0; i < p.n; i++) values.push(plan.priceCents);
        }
      }
      return {
        key: v.key,
        weight: v.weight,
        visitors: c?.visitors ?? 0,
        checkoutStarts: c?.starts ?? 0,
        purchases: bought,
        trials,
        paid,
        values,
      };
    });
    const mixed = currencies.size > 1;
    const currency = currencies.size === 1 ? [...currencies][0]! : null;
    const control = arms[0]!;
    const sample = (a: (typeof arms)[number]) => ({ n: a.visitors, values: a.values });
    const count = (a: (typeof arms)[number]) => (row.metric === 'paid' ? a.paid : a.purchases);
    const vsControl = (a: (typeof arms)[number]) => {
      if (row.metric === 'revenue') {
        // A few payments per group first: with none on one side, its uncertainty is missing and the bootstrap is
        // overconfident. Seeded per test and run: the interval does not move on a page refresh.
        if (mixed || control.values.length < MIN_PAYERS || a.values.length < MIN_PAYERS) return null;
        return compareRevenue(sample(control), sample(a), { seed: hash32(`${row.id}:${run}:${a.key}`) });
      }
      return compare({ visitors: control.visitors, conversions: count(control) }, { visitors: a.visitors, conversions: count(a) });
    };
    const needed =
      row.metric === 'revenue'
        ? mixed ? Infinity : revenueSampleSize(sample(control), row.mde)
        : sampleSizePerVariant(control.visitors > 0 ? count(control) / control.visitors : 0, row.mde);
    return {
      variants: arms.map(({ values, ...a }, i) => ({
        ...a,
        revenue: mixed ? null : values.reduce((sum, x) => sum + x, 0),
        vsControl: i === 0 ? null : vsControl(arms[i]!),
      })),
      currency,
      srmPValue: srm(arms.map((a) => a.visitors), arms.map((a) => a.weight)).pValue,
      neededPerVariant: Number.isFinite(needed) ? needed : null,
    };
  }
}
