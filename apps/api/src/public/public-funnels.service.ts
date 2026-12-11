import { Injectable } from '@nestjs/common';
import { FunnelConfig, type PublicFunnel } from '@funnel-lab/contracts';
import { z } from 'zod';
import { CacheService, type CacheResult } from '../cache/cache.service';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.module';

/**
 * Two kinds of cache keys (docs/architecture.md → "Кеш"):
 * - pointer  `pub:funnel:{ws}:{slug}` → which version is live. Mutable, so short TTL + invalidated on publish.
 * - version  `pub:funnel-version:{id}:{v}` → the config. Immutable, so it never needs invalidation,
 *   and visitors who started on an older version can keep getting it.
 */
const POINTER_TTL_S = 300;
const MISSING_TTL_S = 30;
const VERSION_TTL_S = 24 * 3600;

/** Cached values are re-checked on read: a corrupted entry is dropped and reloaded instead of served (CacheService). */
const Pointer = z.object({ funnelId: z.uuid(), version: z.number().int().min(1) }).nullable();
type Pointer = z.infer<typeof Pointer>;
const CachedConfig = FunnelConfig.nullable();

export const pointerKey = (ws: string, slug: string) => `pub:funnel:${ws}:${slug}`;
export const versionKey = (funnelId: string, version: number) => `pub:funnel-version:${funnelId}:${version}`;

@Injectable()
export class PublicFunnelsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly cache: CacheService,
    private readonly redis: RedisService,
  ) {}

  async getPublished(ws: string, slug: string): Promise<{ funnel: PublicFunnel; cache: CacheResult<unknown>['status'] } | null> {
    const pointer = await this.cache.getOrLoad<Pointer>(
      pointerKey(ws, slug),
      (value) => (value ? POINTER_TTL_S : MISSING_TTL_S),
      async () => {
        const f = await this.prisma.funnel.findFirst({
          where: { slug, workspace: { slug: ws }, publishedVersion: { not: null } },
          select: { id: true, publishedVersion: true },
        });
        return f ? { funnelId: f.id, version: f.publishedVersion! } : null;
      },
      Pointer,
    );
    if (!pointer.value) return null;
    const { funnelId, version } = pointer.value;

    const config = await this.cache.getOrLoad(
      versionKey(funnelId, version),
      // Only a real config is immutable. A miss here means an inconsistent pointer: keep it briefly, not for a day.
      (value) => (value ? VERSION_TTL_S : MISSING_TTL_S),
      async () => {
        const row = await this.prisma.funnelVersion.findUnique({ where: { funnelId_version: { funnelId, version } } });
        return row ? FunnelConfig.parse(row.config) : null;
      },
      CachedConfig,
    );
    if (!config.value) return null;

    const statuses = [pointer.status, config.status];
    const status = statuses.includes('BYPASS') ? 'BYPASS' : statuses.every((s) => s === 'HIT') ? 'HIT' : 'MISS';
    return { funnel: { funnelId, workspace: ws, slug, version, config: config.value }, cache: status };
  }

  /** Best effort right after publish (fast path). */
  invalidate(ws: string, slug: string) {
    return this.cache.invalidate(pointerKey(ws, slug));
  }

  /** Worker path: throws on failure so BullMQ retries it. */
  async invalidateOrThrow(ws: string, slug: string) {
    await this.redis.del(pointerKey(ws, slug));
  }
}
