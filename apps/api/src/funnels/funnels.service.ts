import { ConflictException, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import {
  FunnelConfig,
  FunnelDraft,
  fitnessQuizTemplate,
  type CreateFunnelRequest,
  type FunnelDetail,
  type FunnelSummary,
  type PublishResult,
  type UpdateFunnelRequest,
} from '@funnel-lab/contracts';
import type { WorkspaceContext } from '../common/http';
import { OutboxService } from '../outbox/outbox.service';
import { PrismaService } from '../prisma/prisma.service';
import { PublicFunnelsService } from '../public/public-funnels.service';
import type { Funnel } from '../generated/prisma/client';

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
  ) {}

  async list(workspaceId: string): Promise<FunnelSummary[]> {
    // Drafts can be 256 KB each and the list never shows them. Capped until the list gets cursor pagination.
    const funnels = await this.prisma.funnel.findMany({ where: { workspaceId }, orderBy: { updatedAt: 'desc' }, omit: { draft: true }, take: 200 });
    return funnels.map(toSummary);
  }

  async get(workspaceId: string, id: string): Promise<FunnelDetail> {
    const funnel = await this.find(workspaceId, id);
    return { ...toSummary(funnel), draft: FunnelDraft.parse(funnel.draft) };
  }

  async create(workspaceId: string, input: CreateFunnelRequest): Promise<FunnelDetail> {
    const funnel = await this.prisma.funnel.create({
      data: { workspaceId, name: input.name, slug: input.slug, draft: fitnessQuizTemplate },
    });
    return { ...toSummary(funnel), draft: fitnessQuizTemplate };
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

      const version = (funnel.publishedVersion ?? 0) + 1;
      const created = await tx.funnelVersion.create({ data: { funnelId: id, version, config: parsed.data } });
      await tx.funnel.update({ where: { id }, data: { publishedVersion: version, publishedRevision: funnel.revision } });
      await this.outbox.add(tx, 'funnel.published', { funnelId: id, workspace: ws.slug, slug: funnel.slug, version });
      return { version, publishedAt: created.publishedAt.toISOString(), slug: funnel.slug };
    });
    await this.publicFunnels.invalidate(ws.slug, result.slug);
    return { version: result.version, publishedAt: result.publishedAt };
  }

  private async find(workspaceId: string, id: string) {
    const funnel = await this.prisma.funnel.findFirst({ where: { id, workspaceId } });
    if (!funnel) throw new NotFoundException('Funnel not found');
    return funnel;
  }
}
