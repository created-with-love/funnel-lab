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
import { PrismaService } from '../prisma/prisma.service';
import type { Funnel } from '../generated/prisma/client';

const toSummary = (f: Funnel): FunnelSummary => ({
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
  constructor(private readonly prisma: PrismaService) {}

  async list(workspaceId: string): Promise<FunnelSummary[]> {
    const funnels = await this.prisma.funnel.findMany({ where: { workspaceId }, orderBy: { updatedAt: 'desc' } });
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

  /** Validates the graph and stores an immutable version. Visitors only ever see published versions. */
  async publish(workspaceId: string, id: string): Promise<PublishResult> {
    return this.prisma.$transaction(async (tx) => {
      // Row lock: two parallel publishes of the same funnel cannot pick the same version number.
      const rows = await tx.$queryRaw<Funnel[]>`SELECT * FROM "Funnel" WHERE id = ${id}::uuid AND "workspaceId" = ${workspaceId}::uuid FOR UPDATE`;
      const funnel = rows[0];
      if (!funnel) throw new NotFoundException('Funnel not found');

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
      return { version, publishedAt: created.publishedAt.toISOString() };
    });
  }

  private async find(workspaceId: string, id: string) {
    const funnel = await this.prisma.funnel.findFirst({ where: { id, workspaceId } });
    if (!funnel) throw new NotFoundException('Funnel not found');
    return funnel;
  }
}
