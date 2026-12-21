import { BadRequestException, ConflictException, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import {
  firstStepSignature,
  FunnelConfig,
  FunnelDraft,
  FUNNEL_TEMPLATES,
  type CreateFunnelRequest,
  type DailyStats,
  type FunnelDetail,
  type FunnelReport,
  type FunnelStats,
  type FunnelVersionSummary,
  type FunnelSummary,
  type PublishResult,
  type UpdateFunnelRequest,
} from '@funnel-lab/contracts';

const DAY_MS = 24 * 3600_000;
import type { WorkspaceContext } from '../common/http';
import { RollupService } from '../analytics/rollup.service';
import { OutboxService } from '../outbox/outbox.service';
import { PrismaService } from '../prisma/prisma.service';
import { PublicFunnelsService } from '../public/public-funnels.service';
import { Prisma, type Funnel } from '../generated/prisma/client';

const toSummary = (f: Omit<Funnel, 'draft'>): FunnelSummary => ({
  id: f.id,
  name: f.name,
  slug: f.slug,
  revision: f.revision,
  publishedVersion: f.publishedVersion,
  hasUnpublishedChanges: f.publishedRevision !== f.revision,
  updatedAt: f.updatedAt.toISOString(),
});

@Injectable()
export class FunnelsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly outbox: OutboxService,
    private readonly publicFunnels: PublicFunnelsService,
    private readonly rollup: RollupService,
  ) {}

  async list(workspaceId: string): Promise<FunnelSummary[]> {
    // Drafts can be 256 KB each and the list never shows them. Capped until the list gets cursor pagination.
    const funnels = await this.prisma.funnel.findMany({ where: { workspaceId }, orderBy: { updatedAt: 'desc' }, omit: { draft: true }, take: 200 });
    return funnels.map(toSummary);
  }

  async get(workspaceId: string, id: string): Promise<FunnelDetail> {
    const funnel = await this.find(workspaceId, id);
    // The live config is cached (immutable version key), so this is usually a Redis read, not another Postgres query.
    const live = funnel.publishedVersion === null ? null : (await this.publicFunnels.versionConfig(id, funnel.publishedVersion)).value;
    return { ...toSummary(funnel), draft: FunnelDraft.parse(funnel.draft), liveFirstStep: live ? firstStepSignature(live) : null };
  }

  async create(workspaceId: string, input: CreateFunnelRequest): Promise<FunnelDetail> {
    const draft = FUNNEL_TEMPLATES[input.template];
    const funnel = await this.prisma.funnel.create({ data: { workspaceId, name: input.name, slug: input.slug, draft } });
    return { ...toSummary(funnel), draft, liveFirstStep: null };
  }

  /**
   * A copy of the funnel's current draft under a free address ("quiz-copy", "quiz-copy-2", …), never published: the
   * usual start of an A/B variant. The source's first step comes along, so the copy can join a test with it.
   */
  async duplicate(workspaceId: string, id: string, as: 'copy' | 'variant' = 'copy'): Promise<FunnelDetail> {
    const source = await this.find(workspaceId, id);
    // The live version when there is one: a saved but unpublished first step would keep the copy out of a test with it.
    const draft = source.publishedVersion === null
      ? FunnelDraft.parse(source.draft)
      : FunnelDraft.parse((await this.publicFunnels.versionConfig(id, source.publishedVersion)).value ?? source.draft);
    const name = `${source.name.slice(0, 68)} (${as === 'copy' ? 'copy' : 'variant B'})`;
    const base = `${source.slug.slice(0, 33).replace(/-+$/, '')}-${as === 'copy' ? 'copy' : 'variant-b'}`; // room for "-variant-b-99" within 48
    for (let attempt = 0; ; attempt++) {
      const taken = new Set((await this.prisma.funnel.findMany({ where: { workspaceId, slug: { startsWith: base } }, select: { slug: true } })).map((f) => f.slug));
      let slug = base;
      for (let n = 2; taken.has(slug); n++) slug = `${base}-${n}`;
      try {
        const funnel = await this.prisma.funnel.create({ data: { workspaceId, name, slug, draft } });
        return this.get(workspaceId, funnel.id);
      } catch (err) {
        // Two copies at once took the same address: pick the next one.
        if (attempt < 3 && err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') continue;
        throw err;
      }
    }
  }

  /**
   * Optimistic locking: the update only matches the row if the client saw the latest revision.
   * Two tabs editing the same funnel → the second save gets 409 instead of silently overwriting the first.
   */
  async update(workspaceId: string, id: string, input: UpdateFunnelRequest): Promise<FunnelDetail> {
    const result = await this.prisma.funnel.updateMany({
      where: { id, workspaceId, revision: input.revision },
      data: {
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.draft !== undefined ? { draft: input.draft } : {}),
        revision: { increment: 1 },
      },
    });
    if (result.count === 0) {
      await this.find(workspaceId, id); // 404 if it does not exist (or belongs to another workspace)
      throw new ConflictException('The funnel was changed by someone else. Reload to get the latest version.');
    }
    return this.get(workspaceId, id);
  }

  /**
   * Validates the graph and stores an immutable version. Visitors only ever see published versions.
   * The cache invalidation job is written to the outbox in the same transaction (ADR-002),
   * then the pointer is also dropped right away so the author sees the new version on the next request.
   */
  async publish(ws: WorkspaceContext, id: string, revision: number): Promise<PublishResult> {
    const workspaceId = ws.id;
    const result = await this.prisma.$transaction(async (tx) => {
      // Row lock: two parallel publishes of the same funnel cannot pick the same version number.
      const rows = await tx.$queryRaw<Funnel[]>`SELECT * FROM "Funnel" WHERE id = ${id}::uuid AND "workspaceId" = ${workspaceId}::uuid FOR UPDATE`;
      const funnel = rows[0];
      if (!funnel) throw new NotFoundException('Funnel not found');
      if (funnel.revision !== revision) throw new ConflictException('The draft changed since you loaded it. Reload to review it.');

      const parsed = FunnelConfig.safeParse(funnel.draft);
      if (!parsed.success) {
        throw new UnprocessableEntityException({
          title: 'Funnel cannot be published',
          issues: parsed.error.issues.map((i) => ({ path: i.path.map((p) => (typeof p === 'symbol' ? String(p) : p)), message: i.message })),
        });
      }
      if (funnel.publishedRevision === funnel.revision && funnel.publishedVersion !== null) {
        throw new ConflictException('Nothing to publish: the draft has not changed since the last version');
      }

      // A funnel in an active A/B test shares its first step with the test's other funnels (visitors answer it in one
      // and continue in another). Publishing a different first step would send them down the wrong routes.
      if (funnel.publishedVersion !== null) {
        const live = await tx.funnelVersion.findUnique({ where: { funnelId_version: { funnelId: id, version: funnel.publishedVersion } } });
        if (live && firstStepSignature(FunnelConfig.parse(live.config)) !== firstStepSignature(parsed.data)) {
          // Running and paused tests route visitors by the first step; so does an ended test that ships its winner.
          const tests = await tx.experiment.findMany({
            where: { OR: [{ status: { in: ['running', 'paused'] } }, { status: 'ended', winner: { not: null } }], funnel: { workspaceId } },
            select: { name: true, variants: true, status: true, winner: true },
          });
          // An ended test routes only through its entry funnel (A) and its winner: the losing funnels are free again.
          const routed = (t: (typeof tests)[number]) => {
            const variants = t.variants as { key: string; funnelId: string }[];
            return t.status === 'ended' ? variants.filter((v) => v.key === 'A' || v.key === t.winner) : variants;
          };
          const inTest = tests.find((t) => routed(t).some((v) => v.funnelId === id));
          if (inTest) {
            throw new ConflictException(
              inTest.status === 'ended'
                ? `"${inTest.name}" sends its traffic to this funnel's group: stop that first, then change the first step`
                : `"${inTest.name}" uses this funnel: its first step cannot change while the test is running or paused`,
            );
          }
        }
      }

      const version = (funnel.publishedVersion ?? 0) + 1;
      const created = await tx.funnelVersion.create({ data: { funnelId: id, version, config: parsed.data } });
      await tx.funnel.update({ where: { id }, data: { publishedVersion: version, publishedRevision: funnel.revision } });
      await this.outbox.add(tx, 'funnel.published', { funnelId: id, workspace: ws.slug, slug: funnel.slug, version });
      return { version, publishedAt: created.publishedAt.toISOString(), slug: funnel.slug };
    });
    await this.publicFunnels.invalidate(ws.slug, result.slug, id, result.version);
    return { version: result.version, publishedAt: result.publishedAt };
  }

  /**
   * Unique visitors per step of the live version over the last `days`. Raw events, one indexed range scan;
   * week 4 replaces this with rollup tables once the event table gets big (ADR-006).
   */
  async stats(workspaceId: string, id: string, days: number): Promise<FunnelStats> {
    const funnel = await this.find(workspaceId, id);
    const version = funnel.publishedVersion;
    if (version === null) return { days, version: null, visitors: 0, steps: [], checkoutStarts: 0, purchases: 0 };

    const since = new Date(Date.now() - days * 24 * 3600_000);
    const [rows, totals, published, purchases] = await Promise.all([
      this.prisma.$queryRaw<{ stepId: string | null; name: string; visitors: number }[]>`
        SELECT "stepId", name, COUNT(DISTINCT "visitorId")::int AS visitors
        FROM "Event"
        WHERE "funnelId" = ${id}::uuid AND "occurredAt" >= ${since}
        GROUP BY "stepId", name`,
      this.prisma.$queryRaw<{ visitors: number }[]>`
        SELECT COUNT(DISTINCT "visitorId")::int AS visitors
        FROM "Event"
        WHERE "funnelId" = ${id}::uuid AND "occurredAt" >= ${since}`,
      this.prisma.funnelVersion.findUniqueOrThrow({ where: { funnelId_version: { funnelId: id, version } } }),
      // Confirmed by the provider's webhook, not by the browser reaching the thank-you page.
      this.prisma.checkout.count({ where: { funnelId: id, status: 'completed', createdAt: { gte: since } } }),
    ]);
    const count = (stepId: string | null, name: string) => rows.find((r) => r.stepId === stepId && r.name === name)?.visitors ?? 0;
    // All versions count (a publish must not reset the numbers, and visitors finish on the version they started);
    // rows are the live version's steps in config order, so the admin reads the funnel top to bottom.
    const config = FunnelConfig.parse(published.config);
    const steps = config.steps.map((s) => ({ stepId: s.id, views: count(s.id, 'step_view'), completes: count(s.id, 'step_complete') }));
    const paywall = config.steps.find((s) => s.type === 'paywall');
    return { days, version, visitors: totals[0]?.visitors ?? 0, steps, checkoutStarts: paywall ? count(paywall.id, 'checkout_start') : 0, purchases };
  }

  /**
   * Drop-off report over [from, to] (UTC days, at most 90): the live version's steps in order with their unique
   * visitors over the whole range (raw events, one indexed range scan on funnelId + occurredAt), then checkouts
   * opened and confirmed.
   */
  async report(workspaceId: string, id: string, from: string, to: string): Promise<FunnelReport> {
    const funnel = await this.find(workspaceId, id);
    const [start, end] = [new Date(`${from}T00:00:00Z`), new Date(`${to}T00:00:00Z`)];
    // A round trip catches impossible days too: 2026-02-31 parses as March 3.
    const real = (d: Date, text: string) => !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === text;
    if (!real(start, from) || !real(end, to)) {
      throw new BadRequestException('Dates must be YYYY-MM-DD');
    }
    if (end < start) throw new BadRequestException('The range ends before it starts');
    if (end.getTime() - start.getTime() > 89 * DAY_MS) throw new BadRequestException('At most 90 days');
    const empty = { from, to, version: funnel.publishedVersion, steps: [], checkoutStarts: 0, purchases: 0 };
    if (funnel.publishedVersion === null) return empty;
    const { value: config } = await this.publicFunnels.versionConfig(id, funnel.publishedVersion);
    if (!config) return empty;
    const until = new Date(end.getTime() + DAY_MS);
    const [rows, checkouts] = await Promise.all([
      // Unique visitors over the whole range, from raw events: the rollup's per-day uniques can't be added up (someone
      // who came back on 3 days would count 3 times, and a step could show more visitors than the one before it).
      this.prisma.$queryRaw<{ stepId: string; visitors: number }[]>`
        SELECT "stepId", COUNT(DISTINCT "visitorId")::int AS visitors
        FROM "Event"
        WHERE "funnelId" = ${id}::uuid AND "occurredAt" >= ${start} AND "occurredAt" < ${until}
          AND name = 'step_view' AND "stepId" IS NOT NULL
        GROUP BY "stepId"`,
      this.prisma.checkout.groupBy({ by: ['status'], where: { funnelId: id, createdAt: { gte: start, lt: until } }, _count: true }),
    ]);
    const visitors = (stepId: string) => rows.find((r) => r.stepId === stepId)?.visitors ?? 0;
    const opened = checkouts.reduce((n, c) => n + c._count, 0);
    return {
      from,
      to,
      version: funnel.publishedVersion,
      steps: config.steps.map((s) => {
        // Loss is only meaningful from the single step that leads here: a branch or a merge has no one "previous".
        const from = [...new Set(config.routes.filter((r) => r.to === s.id).map((r) => r.from))];
        return { stepId: s.id, title: s.title, type: s.type, visitors: visitors(s.id), previous: from.length === 1 ? from[0]! : null };
      }),
      checkoutStarts: opened,
      purchases: checkouts.find((c) => c.status === 'completed')?._count ?? 0,
    };
  }

  /** Published versions, newest first (the last 50): what each looked like, to load one back into the draft. */
  async versions(workspaceId: string, id: string): Promise<FunnelVersionSummary[]> {
    const funnel = await this.find(workspaceId, id);
    const rows = await this.prisma.funnelVersion.findMany({ where: { funnelId: id }, orderBy: { version: 'desc' }, take: 50 });
    return rows.map((r) => ({
      version: r.version,
      publishedAt: r.publishedAt.toISOString(),
      steps: (r.config as { steps?: unknown[] }).steps?.length ?? 0,
      live: r.version === funnel.publishedVersion,
    }));
  }

  /** One published version's config: the editor loads it as unsaved changes, and a save makes it the draft. */
  async version(workspaceId: string, id: string, version: number): Promise<FunnelDraft> {
    await this.find(workspaceId, id);
    if (version < 1 || version > 2_147_483_647) throw new NotFoundException('No such version'); // int4 column
    const row = await this.prisma.funnelVersion.findUnique({ where: { funnelId_version: { funnelId: id, version } } });
    if (!row) throw new NotFoundException('No such version');
    return FunnelDraft.parse(row.config);
  }

  /** Per-day trend from the rollup table. Empty until the funnel is published. */
  async daily(workspaceId: string, id: string, days: number): Promise<DailyStats> {
    const funnel = await this.find(workspaceId, id);
    return funnel.publishedVersion === null ? [] : this.rollup.daily(id, funnel.publishedVersion, days);
  }

  private async find(workspaceId: string, id: string) {
    const funnel = await this.prisma.funnel.findFirst({ where: { id, workspaceId } });
    if (!funnel) throw new NotFoundException('Funnel not found');
    return funnel;
  }
}
