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
import { bucket, compare, pickByWeight, sampleSizePerVariant, srm } from '@funnel-lab/stats';
import { z } from 'zod';
import type { Experiment as ExperimentRow } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { PublicFunnelsService } from '../public/public-funnels.service';

const Variants = z.array(ExperimentVariant);
const Conditions = z.array(ExperimentCondition);
/**
 * How long the public side may serve a cached "which tests are active on this funnel". A change clears it in the API
 * process that made it; other processes see it within this time (a pause can admit visitors for up to 10 s more).
 */
const RUNNING_TTL_MS = 10_000;

type FunnelRef = { id: string; name: string; slug: string; publishedVersion: number | null };
type FirstStep = FunnelConfig['steps'][number];
/** Tests that matter to the entry funnel: the running one admits new visitors; paused ones still route their participants. */
type Active = { running: ExperimentRow | null; paused: boolean };

/**
 * A/B tests between funnels (ADR-005, revised).
 * - The test belongs to its entry funnel (group A). After the first step, the entry funnel asks `assign`; a visitor
 *   who matches the conditions and falls into the traffic share gets a group by weight, stored once (the unit of
 *   analysis). Groups B–D continue in their own funnel from the step after the shared first step.
 * - The group is a pure function of (visitor, test), so a retry or a second server gives the same answer.
 * - Groups and shares freeze at the first start: changing them later would mix two samples in one result.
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
      this.prisma.experiment.findMany({
        where: { funnel: { workspaceId } },
        orderBy: { createdAt: 'desc' },
        include: { _count: { select: { assignments: true } } },
      }),
      this.funnels(workspaceId),
    ]);
    return Promise.all(rows.map((row) => this.summary(row, funnels, row._count.assignments)));
  }

  async get(workspaceId: string, id: string): Promise<Experiment> {
    return this.detail(workspaceId, await this.row(workspaceId, id));
  }

  async create(workspaceId: string, body: CreateExperimentRequest): Promise<Experiment> {
    await this.checkFunnels(workspaceId, body);
    const row = await this.prisma.experiment.create({
      data: { funnelId: body.variants[0]!.funnelId, name: body.name, traffic: body.traffic, variants: body.variants, conditions: body.conditions, mde: body.mde },
    });
    return this.detail(workspaceId, row);
  }

  /** Draft: anything. Paused: everything but the groups and their shares. Running: pause first. */
  async update(workspaceId: string, id: string, body: UpdateExperimentRequest): Promise<Experiment> {
    const current = await this.row(workspaceId, id);
    if (current.status === 'running') throw new ConflictException('Pause the test to edit it');
    await this.checkFunnels(workspaceId, body);
    const data = { funnelId: body.variants[0]!.funnelId, name: body.name, traffic: body.traffic, variants: body.variants, conditions: body.conditions, mde: body.mde };
    // New groups or shares after a start: the old participants were split the old way, so mixing them in would bias
    // the comparison. The test starts over instead: participants and results are cleared, and it is a draft again.
    await this.prisma.$transaction(async (tx) => {
      // Decided on the row as it is now, locked: a start (and pause) since the read above changes what this edit means.
      const fresh = (await tx.$queryRaw<ExperimentRow[]>`SELECT * FROM "Experiment" WHERE id = ${id}::uuid FOR UPDATE`)[0];
      if (!fresh || fresh.status === 'running') throw new ConflictException('Pause the test to edit it');
      const regrouped = JSON.stringify(Variants.parse(fresh.variants)) !== JSON.stringify(body.variants);
      const restart = regrouped && fresh.startedAt !== null;
      await tx.experiment.update({ where: { id }, data: restart ? { ...data, status: 'draft', startedAt: null } : data });
      if (restart) await tx.assignment.deleteMany({ where: { experimentId: id } });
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
      const other = await tx.experiment.findFirst({ where: { funnelId: current.funnelId, status: 'running', id: { not: id } }, select: { name: true } });
      if (other) throw new ConflictException(`"${other.name}" is already running on this entry funnel`);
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

  async remove(workspaceId: string, id: string): Promise<void> {
    const current = await this.row(workspaceId, id);
    const { count } = await this.prisma.experiment.deleteMany({ where: { id, status: { not: 'running' } } });
    if (count === 0) throw new ConflictException('Pause the test before deleting it');
    this.forget(current.funnelId);
  }

  // ---- public ----

  /** Cheap check the entry funnel makes on its first step: is there anything to ask `assign` about? */
  async isRunning(funnelId: string) {
    const { running, paused } = await this.activeFor(funnelId);
    return { running: running !== null || paused };
  }

  /**
   * The visitor's group, decided once and stored. A visitor already in the test keeps their group even if the
   * conditions or the traffic share changed since. `country` comes from the hosting platform, never from the body.
   */
  async assign(body: AssignRequest, country: string | null): Promise<Assignment> {
    const { running, paused } = await this.activeFor(body.funnelId);
    if (!running && !paused) return { experiment: null };
    // A participant keeps their group while the test is running or paused: they started in that funnel.
    const stored = await this.prisma.assignment.findFirst({
      where: { visitorId: body.visitorId, experiment: { funnelId: body.funnelId, status: { in: ['running', 'paused'] } } },
      include: { experiment: true },
      orderBy: { assignedAt: 'desc' },
    });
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
        INSERT INTO "Assignment" ("experimentId", "visitorId", "variant", "assignedAt")
        SELECT ${experiment.id}::uuid, ${body.visitorId}::uuid, ${variant.key}, (${new Date().toISOString()}::timestamptz AT TIME ZONE 'UTC')
        -- assignedAt from this process's clock, like checkout times, which results compare it with
        WHERE EXISTS (SELECT 1 FROM "Experiment" WHERE id = ${experiment.id}::uuid AND status = 'running' AND variants = ${JSON.stringify(variants)}::jsonb)
        ON CONFLICT DO NOTHING`;
      if (inserted === 0) {
        // Either a parallel request stored this visitor first (keep that group), or the test changed: not in it.
        const existing = await this.prisma.assignment.findUnique({ where: { experimentId_visitorId: { experimentId: experiment.id, visitorId: body.visitorId } } });
        if (existing?.variant !== variant.key) return { experiment: null };
      }
    }
    return { experiment: { id: experiment.id, variant: variant.key, next } };
  }

  // ---- internals ----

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
    const [running, paused] = await Promise.all([
      this.prisma.experiment.findFirst({ where: { funnelId, status: 'running' } }),
      this.prisma.experiment.count({ where: { funnelId, status: 'paused' } }),
    ]);
    if (this.active.size > 10_000) this.active.clear(); // random funnel ids must not grow memory forever
    const value = { running, paused: paused > 0 };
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
      participants,
      createdAt: row.createdAt.toISOString(),
      startedAt: row.startedAt?.toISOString() ?? null,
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
    const variants = Variants.parse(row.variants);
    const funnels = await this.funnels(workspaceId);
    const funnelIds = variants.map((v) => v.funnelId);
    const counts = await this.prisma.$queryRaw<{ variant: string; visitors: number; starts: number; purchases: number }[]>`
      SELECT a.variant,
             COUNT(*)::int AS visitors,
             COUNT(*) FILTER (WHERE EXISTS (
               SELECT 1 FROM "Checkout" c
               WHERE c."visitorId" = a."visitorId" AND c."funnelId" = ANY(${funnelIds}::uuid[]) AND c."createdAt" >= a."assignedAt"))::int AS starts,
             COUNT(*) FILTER (WHERE EXISTS (
               SELECT 1 FROM "Checkout" c
               WHERE c."visitorId" = a."visitorId" AND c."funnelId" = ANY(${funnelIds}::uuid[]) AND c."createdAt" >= a."assignedAt"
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
      ...(await this.summary(row, funnels, arms.reduce((s, a) => s + a.visitors, 0))),
      results: {
        variants: arms.map((a, i) => ({ ...a, vsControl: i === 0 ? null : compare(toArm(control), toArm(a)) })),
        srmPValue: srm(arms.map((a) => a.visitors), arms.map((a) => a.weight)).pValue,
        neededPerVariant: Number.isFinite(needed) ? needed : null,
      },
    };
  }
}
