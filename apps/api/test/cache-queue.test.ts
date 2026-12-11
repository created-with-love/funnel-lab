import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { INestApplicationContext } from '@nestjs/common';
import { CacheService, withJitter } from '../src/cache/cache.service';
import type { Env } from '../src/config/env';
import { MAX_OUTBOX_ATTEMPTS } from '../src/outbox/outbox.service';
import { pointerKey, versionKey } from '../src/public/public-funnels.service';
import { backoffDelay } from '../src/queue/jobs';
import { QueueService } from '../src/queue/queue.service';
import { RateLimiter } from '../src/security/rate-limiter';
import { RedisService } from '../src/redis/redis.module';
import { OutboxRelay } from '../src/worker/outbox.relay';
import { createTestApp, createTestWorker, OPS_TOKEN, ORIGIN, resetDb, signIn } from './app';

let ctx: Awaited<ReturnType<typeof createTestApp>>;
let queues: QueueService;

beforeAll(async () => {
  ctx = await createTestApp();
  queues = ctx.app.get(QueueService);
});
afterAll(async () => {
  await ctx.app.close();
});
beforeEach(async () => {
  await resetDb(ctx.prisma, ctx.redis);
});

const post = (path: string, cookie?: string) => {
  const req = ctx.http().post(path).set('Origin', ORIGIN);
  return cookie ? req.set('Cookie', cookie) : req;
};

async function publishedFunnel() {
  const cookie = await signIn(ctx.http, 'ann@example.com');
  const me = await ctx.http().get('/v1/me').set('Cookie', cookie).expect(200);
  const ws = me.body.workspaces[0].slug as string;
  const created = await post(`/v1/workspaces/${ws}/funnels`, cookie).send({ name: 'Quiz', slug: 'quiz' }).expect(201);
  const id = created.body.id as string;
  await post(`/v1/workspaces/${ws}/funnels/${id}/publish`, cookie).send({ revision: 0 }).expect(201);
  return { cookie, ws, id, publicUrl: `/v1/public/funnels/${ws}/quiz` };
}

async function waitFor<T>(check: () => Promise<T | undefined | false>, timeoutMs = 5000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error('Timed out waiting');
    await new Promise((r) => setTimeout(r, 50));
  }
}

describe('public funnel cache', () => {
  it('serves only published funnels, from Postgres first and from Redis after', async () => {
    const { publicUrl, id } = await publishedFunnel();

    const first = await ctx.http().get(publicUrl).expect(200);
    expect(first.headers['x-cache']).toBe('MISS');
    expect(first.body).toMatchObject({ funnelId: id, slug: 'quiz', version: 1 });
    expect(first.body.config.steps.length).toBeGreaterThan(2);

    const second = await ctx.http().get(publicUrl).expect(200);
    expect(second.headers['x-cache']).toBe('HIT');
    expect(second.body).toEqual(first.body);
  });

  it('answers 304 to a matching ETag and sets CDN-friendly cache headers', async () => {
    const { publicUrl } = await publishedFunnel();
    const res = await ctx.http().get(publicUrl).expect(200);
    expect(res.headers['cache-control']).toContain('s-maxage=60');
    await ctx.http().get(publicUrl).set('If-None-Match', res.headers['etag']!).expect(304);
  });

  it('shows a new version right after publish, and never the draft', async () => {
    const { cookie, ws, id, publicUrl } = await publishedFunnel();
    await ctx.http().get(publicUrl).expect(200); // warm the cache with v1

    const detail = await ctx.http().get(`/v1/workspaces/${ws}/funnels/${id}`).set('Cookie', cookie).expect(200);
    const draft = { ...detail.body.draft, theme: { ...detail.body.draft.theme, primary: '#ff0066' } };
    await ctx.http().patch(`/v1/workspaces/${ws}/funnels/${id}`).set('Origin', ORIGIN).set('Cookie', cookie)
      .send({ draft, revision: detail.body.revision }).expect(200);
    expect((await ctx.http().get(publicUrl).expect(200)).body.version).toBe(1); // draft is not public

    await post(`/v1/workspaces/${ws}/funnels/${id}/publish`, cookie).send({ revision: detail.body.revision + 1 }).expect(201);
    const after = await ctx.http().get(publicUrl).expect(200);
    expect(after.body.version).toBe(2);
    expect(after.body.config.theme.primary).toBe('#ff0066');
  });

  it('returns 404 for unpublished, unknown and malformed slugs (and caches the miss)', async () => {
    const cookie = await signIn(ctx.http, 'ann@example.com');
    const ws = (await ctx.http().get('/v1/me').set('Cookie', cookie)).body.workspaces[0].slug as string;
    await post(`/v1/workspaces/${ws}/funnels`, cookie).send({ name: 'Draft', slug: 'draft-only' }).expect(201);

    const res = await ctx.http().get(`/v1/public/funnels/${ws}/draft-only`).expect(404);
    expect(res.headers['content-type']).toContain('application/problem+json');
    expect(await ctx.redis.get(pointerKey(ws, 'draft-only'))).toBe('null');
    await ctx.http().get('/v1/public/funnels/nope/nothing').expect(404);
    await ctx.http().get('/v1/public/funnels/BAD_WS/x').expect(404);
  });

  it('treats a corrupted or foreign cache entry as a miss and replaces it', async () => {
    const { publicUrl, ws, id } = await publishedFunnel();
    const good = (await ctx.http().get(publicUrl).expect(200)).body;

    for (const junk of ['garbage{', '"str"', '[]', JSON.stringify({ funnelId: 'x', version: 9 })]) {
      await ctx.redis.set(pointerKey(ws, 'quiz'), junk);
      const res = await ctx.http().get(publicUrl).expect(200);
      expect(res.body).toEqual(good);
      expect(JSON.parse((await ctx.redis.get(pointerKey(ws, 'quiz')))!)).toEqual({ funnelId: id, version: 1 });
    }

    // The immutable version key lives a day: a bad entry there must heal on the next read, not in 24 h.
    for (const junk of ['xx{', JSON.stringify({ bad: 1 })]) {
      await ctx.redis.set(versionKey(id, 1), junk, 'EX', 86_400);
      const res = await ctx.http().get(publicUrl).expect(200);
      expect(res.body).toEqual(good);
      expect(JSON.parse((await ctx.redis.get(versionKey(id, 1)))!)).toEqual(good.config);
    }
  });

  it('does not keep a missing version cached for a day', async () => {
    const { publicUrl, ws, id } = await publishedFunnel();
    // A pointer that is ahead of the versions table (should not happen; must not be a 24 h outage if it does).
    await ctx.redis.set(pointerKey(ws, 'quiz'), JSON.stringify({ funnelId: id, version: 2 }));
    await ctx.http().get(publicUrl).expect(404);
    expect(await ctx.redis.ttl(versionKey(id, 2))).toBeLessThanOrEqual(33);
  });
});

describe('CacheService', () => {
  const failingRedis = {
    status: 'ready',
    isAvailable: () => true,
    get: async () => { throw new Error('connection refused'); },
    set: async () => { throw new Error('connection refused'); },
    del: async () => { throw new Error('connection refused'); },
  } as unknown as RedisService;

  it('fails open when a Redis command fails', async () => {
    const cache = new CacheService(failingRedis);
    await expect(cache.getOrLoad('k', 60, async () => 42)).resolves.toEqual({ value: 42, status: 'BYPASS' });
    await expect(cache.invalidate('k')).resolves.toBeUndefined();
  });

  it('fails fast while Redis is unreachable: no command timeouts per request', async () => {
    // Nothing listens on port 1: the client stays disconnected and keeps reconnecting, like during an outage.
    const down = new RedisService({ REDIS_URL: 'redis://127.0.0.1:1/0' } as Env);
    try {
      await down.onModuleInit();
      const cache = new CacheService(down);
      const limiter = new RateLimiter(down);
      const started = Date.now();
      for (let i = 0; i < 5; i++) {
        await expect(cache.getOrLoad(`k${i}`, 60, async () => i)).resolves.toEqual({ value: i, status: 'BYPASS' });
        expect((await limiter.consume('ip', 1, 60_000)).blocked).toBe(false);
      }
      await cache.invalidate('k0');
      expect(await down.isHealthy()).toBe(false);
      expect(Date.now() - started).toBeLessThan(100); // one command timeout alone would be 300 ms
    } finally {
      down.disconnect();
    }
  });

  it('loads once for concurrent misses of the same key', async () => {
    const cache = new CacheService(ctx.redis);
    let loads = 0;
    const load = async () => {
      loads++;
      await new Promise((r) => setTimeout(r, 30));
      return 'value';
    };
    const results = await Promise.all(Array.from({ length: 20 }, () => cache.getOrLoad('stampede', 60, load)));
    expect(loads).toBe(1);
    expect(results.every((r) => r.value === 'value')).toBe(true);
  });

  it('spreads TTLs by ±10 %', () => {
    expect(withJitter(100, () => 0)).toBe(90);
    expect(withJitter(100, () => 1)).toBe(110);
  });
});

describe('outbox and queue', () => {
  it('writes the outbox row in the same transaction as publish, and nothing for a failed publish', async () => {
    const { id } = await publishedFunnel();
    const rows = await ctx.prisma.outboxMessage.findMany();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ queue: 'funnels', name: 'funnel.published', dispatchedAt: null });
    expect(rows[0]!.payload).toMatchObject({ funnelId: id, version: 1, slug: 'quiz' });

    // Unchanged draft → 409, the transaction rolls back, no new outbox row.
    const ws = (rows[0]!.payload as { workspace: string }).workspace;
    const cookie = await signIn(ctx.http, 'ann@example.com');
    await post(`/v1/workspaces/${ws}/funnels/${id}/publish`, cookie).send({ revision: 0 }).expect(409);
    expect(await ctx.prisma.outboxMessage.count()).toBe(1);
  });

  it('hourly cleanup deletes expired sessions, old sign-in tokens and old outbox rows, and keeps live ones', async () => {
    const cookie = await signIn(ctx.http, 'ann@example.com');
    const user = await ctx.prisma.user.findUniqueOrThrow({ where: { email: 'ann@example.com' } });
    const past = new Date(Date.now() - 2 * 24 * 3600 * 1000);
    await ctx.prisma.session.create({ data: { tokenHash: 'expired', userId: user.id, expiresAt: past } });
    await ctx.prisma.magicLinkToken.create({ data: { tokenHash: 'old', email: 'ann@example.com', expiresAt: past } });
    await ctx.prisma.outboxMessage.create({
      data: { queue: 'funnels', name: 'funnel.published', payload: {}, dispatchedAt: new Date(Date.now() - 8 * 24 * 3600 * 1000) },
    });

    const relay = new OutboxRelay(ctx.prisma, queues, { OUTBOX_POLL_MS: 0 } as never);
    expect(await relay.cleanup()).toBe(3);
    await ctx.http().get('/v1/me').set('Cookie', cookie).expect(200); // the live session survived
    expect(await ctx.prisma.magicLinkToken.count()).toBe(1); // the used, still-recent token from sign-in
  });

  it('relays outbox rows to BullMQ exactly once, using the row id as job id', async () => {
    await publishedFunnel();
    const relay = new OutboxRelay(ctx.prisma, queues, { OUTBOX_POLL_MS: 0 } as never);

    expect(await relay.dispatchBatch()).toBe(1);
    expect(await relay.dispatchBatch()).toBe(0);

    const row = await ctx.prisma.outboxMessage.findFirstOrThrow();
    expect(row.dispatchedAt).not.toBeNull();
    const job = await queues.get('funnels').getJob(row.id);
    expect(job?.name).toBe('funnel.published');

    // A crash between "added to Redis" and "marked dispatched" means the row is sent again: BullMQ ignores the duplicate.
    await queues.addRaw(row.queue, row.name, row.payload, row.id);
    expect(await queues.get('funnels').count()).toBe(1);
  });

  it('runs the job in the worker: the stale cache pointer is deleted', async () => {
    const { ws } = await publishedFunnel();
    await ctx.redis.set(pointerKey(ws, 'quiz'), JSON.stringify({ funnelId: 'stale', version: 0 }));

    let worker: INestApplicationContext | undefined;
    try {
      worker = await createTestWorker();
      await worker.get(OutboxRelay).dispatchBatch();
      const row = await ctx.prisma.outboxMessage.findFirstOrThrow();
      await waitFor(async () => (await (await queues.get('funnels').getJob(row.id))?.getState()) === 'completed');
      expect(await ctx.redis.exists(pointerKey(ws, 'quiz'))).toBe(0);
    } finally {
      await worker?.close();
    }
  });

  it('skips a row that cannot be dispatched, so it never blocks the rows behind it, and parks it as dead', async () => {
    // A row from a newer version of the code, for a queue this version does not know, written first.
    const poison = await ctx.prisma.outboxMessage.create({
      data: { queue: 'nope', name: 'x', payload: {}, createdAt: new Date(Date.now() - 60_000) },
    });
    await publishedFunnel();
    const relay = new OutboxRelay(ctx.prisma, queues, { OUTBOX_POLL_MS: 0 } as never);

    expect(await relay.dispatchBatch()).toBe(1); // the publish row goes through despite the poison row ahead of it
    expect(await ctx.prisma.outboxMessage.findUniqueOrThrow({ where: { id: poison.id } })).toMatchObject({
      attempts: 1,
      lastError: 'Unknown queue "nope"',
      dispatchedAt: null,
    });

    for (let i = 1; i < MAX_OUTBOX_ATTEMPTS + 3; i++) await relay.dispatchBatch();
    expect((await ctx.prisma.outboxMessage.findUniqueOrThrow({ where: { id: poison.id } })).attempts).toBe(MAX_OUTBOX_ATTEMPTS);

    // Dead rows are reported separately and no longer count as backlog.
    const ops = await ctx.http().get('/v1/ops/queues').set('Authorization', `Bearer ${OPS_TOKEN}`).expect(200);
    expect(ops.body.outbox).toMatchObject({ pending: 0, dead: 1 });
  });

  it('waits without spending attempts while Redis is down', async () => {
    await publishedFunnel();
    const offline = new QueueService({ REDIS_URL: 'redis://127.0.0.1:1/0' } as Env);
    try {
      const relay = new OutboxRelay(ctx.prisma, offline, { OUTBOX_POLL_MS: 0 } as never);
      expect(await relay.dispatchBatch()).toBe(0);
      expect(await relay.dispatchBatch()).toBe(0);
      const row = await ctx.prisma.outboxMessage.findFirstOrThrow();
      expect(row).toMatchObject({ attempts: 0, dispatchedAt: null });
      expect(row.lastError).toBeTruthy();
    } finally {
      await offline.onModuleDestroy();
    }
    // Back online (the real queues): the row goes out.
    expect(await new OutboxRelay(ctx.prisma, queues, { OUTBOX_POLL_MS: 0 } as never).dispatchBatch()).toBe(1);
  });

  it('queues the sign-in email instead of sending it inside the request', async () => {
    await post('/v1/auth/magic-link').send({ email: 'Ann@Example.com' }).expect(202);
    const [job] = await queues.get('email').getJobs(['waiting']);
    expect(job?.name).toBe('email.magic-link');
    expect(job?.data.to).toBe('ann@example.com');
  });

  it('backs off exponentially with jitter and a cap', () => {
    expect(backoffDelay(1, () => 0)).toBe(500);
    expect(backoffDelay(1, () => 1)).toBe(1000);
    expect(backoffDelay(4, () => 1)).toBe(8000);
    expect(backoffDelay(30, () => 1)).toBe(600_000);
  });
});

describe('security', () => {
  it('applies the per-IP route limits through the real guard (off in the other tests)', async () => {
    const dev = await createTestApp({ NODE_ENV: 'development' });
    try {
      const verify = () => dev.http().post('/v1/auth/verify').set('Origin', ORIGIN).send({ token: 'x'.repeat(32) });
      for (let i = 0; i < 10; i++) expect((await verify()).status).toBe(401);
      const blocked = await verify();
      expect(blocked.status).toBe(429);
      expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
    } finally {
      await dev.app.close();
    }
  });

  it('limits sign-in links per address quietly, without a lockout beyond the window', async () => {
    for (let i = 0; i < 5; i++) await post('/v1/auth/magic-link').send({ email: 'victim@example.com' }).expect(202);
    // Over the limit: the same 202 (nothing to learn for an attacker, no scary error for the owner), but no new link.
    const res = await post('/v1/auth/magic-link').send({ email: 'VICTIM@example.com' }).expect(202);
    expect(res.body).toEqual({ sent: true });
    expect(await ctx.prisma.magicLinkToken.count()).toBe(5);
    expect(await queues.get('email').count()).toBe(5);

    // The block ends with the window (15 min from the first link), not a full window after the last attempt.
    const limiter = ctx.app.get(RateLimiter);
    await ctx.redis.set('rl:late', '5', 'PX', 200); // already at the limit, window almost over
    const late = await limiter.consume('late', 5, 15 * 60_000, 0);
    expect(late.blocked).toBe(true);
    expect(late.retryAfterMs).toBeLessThanOrEqual(200);

    // Another address is not affected, and no email ends up in a Redis key.
    await post('/v1/auth/magic-link').send({ email: 'other@example.com' }).expect(202);
    expect(await ctx.redis.keys('*victim*')).toEqual([]);
  });

  it('keeps global throttler counters in Redis, shared by every API instance', async () => {
    const limiter = ctx.app.get(RateLimiter);
    const hit = () => limiter.increment('203.0.113.7', 60_000, 2, 60_000, 'default');
    expect((await hit()).isBlocked).toBe(false);
    expect((await hit()).isBlocked).toBe(false);
    const third = await hit();
    expect(third).toMatchObject({ totalHits: 3, isBlocked: true });
    expect(third.timeToBlockExpire).toBeGreaterThan(0);
    expect(await ctx.redis.exists('rl:default:203.0.113.7:blocked')).toBe(1);
  });

  it('sends security headers and hides the framework', async () => {
    const res = await ctx.http().get('/healthz').expect(200);
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-frame-options']).toBeDefined();
    expect(res.headers['x-powered-by']).toBeUndefined();
  });

  it('rejects oversized bodies before they reach the code', async () => {
    const huge = { email: 'a@b.co', padding: 'x'.repeat(300 * 1024) };
    await post('/v1/auth/magic-link').send(huge).expect(413);
  });

  it('exposes queue and outbox health to operators only (bearer token), not to signed-in users', async () => {
    const { cookie } = await publishedFunnel();
    await ctx.http().get('/v1/ops/queues').expect(401);
    await ctx.http().get('/v1/ops/queues').set('Cookie', cookie).expect(401);
    await ctx.http().get('/v1/ops/queues').set('Authorization', 'Bearer wrong-token-wrong-token-wrong').expect(401);
    const res = await ctx.http().get('/v1/ops/queues').set('Authorization', `Bearer ${OPS_TOKEN}`).expect(200);
    expect(res.body.outbox).toMatchObject({ pending: 1, dead: 0 });
    expect(res.body.queues.funnels).toMatchObject({ waiting: 0, failed: 0 });
  });

  it('hides the ops endpoint entirely when no OPS_TOKEN is configured', async () => {
    const other = await createTestApp({ OPS_TOKEN: '' });
    try {
      await other.http().get('/v1/ops/queues').set('Authorization', 'Bearer ').expect(404);
    } finally {
      await other.app.close();
    }
  });
});
