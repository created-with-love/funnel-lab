import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ArgumentsHost } from '@nestjs/common';
import { ThrottlerException } from '@nestjs/throttler';
import { fitnessQuizTemplate } from '@funnel-lab/contracts';
import { ProblemFilter } from '../src/common/problem.filter';
import { loadEnv } from '../src/config/env';
import { Prisma } from '../src/generated/prisma/client';
import { createTestApp, ORIGIN, resetDb, signIn } from './app';

let ctx: Awaited<ReturnType<typeof createTestApp>>;

beforeAll(async () => {
  ctx = await createTestApp();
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
const patch = (path: string, cookie: string) => ctx.http().patch(path).set('Origin', ORIGIN).set('Cookie', cookie);
const get = (path: string, cookie?: string) => (cookie ? ctx.http().get(path).set('Cookie', cookie) : ctx.http().get(path));

async function ownerWithFunnel() {
  const cookie = await signIn(ctx.http, 'ann@example.com');
  const me = await get('/v1/me', cookie).expect(200);
  const ws = me.body.workspaces[0].slug as string;
  const created = await post(`/v1/workspaces/${ws}/funnels`, cookie).send({ name: 'Quiz', slug: 'quiz' }).expect(201);
  return { cookie, ws, funnel: created.body as { id: string; revision: number } };
}

describe('health', () => {
  it('reports liveness and readiness without auth', async () => {
    await get('/healthz').expect(200, { status: 'ok' });
    await get('/readyz').expect(200, { status: 'ok', checks: { database: 'ok', redis: 'ok' } });
  });
});

describe('auth', () => {
  it('signs in with a magic link and creates a personal workspace', async () => {
    const cookie = await signIn(ctx.http, 'Ann@Example.com');
    const me = await get('/v1/me', cookie).expect(200);
    expect(me.body.email).toBe('ann@example.com');
    expect(me.body.workspaces).toHaveLength(1);
    expect(me.body.workspaces[0]).toMatchObject({ role: 'owner', readOnly: false });
    // The slug ends up in public funnel URLs, so it must not leak the email.
    expect(me.body.workspaces[0].slug).toMatch(/^ws-[0-9a-f]{10}$/);
  });

  it('handles two first sign-ins for the same new address at the same moment', async () => {
    const links = await Promise.all([0, 1].map(() => post('/v1/auth/magic-link').send({ email: 'new@example.com' }).expect(202)));
    const tokens = links.map((l) => new URL(l.body.devLink).searchParams.get('token'));
    const results = await Promise.all(tokens.map((token) => post('/v1/auth/verify').send({ token })));
    expect(results.map((r) => r.status)).toEqual([204, 204]);
    expect(await ctx.prisma.workspace.count()).toBe(1);
  });

  it('accepts a magic link only once', async () => {
    const link = await post('/v1/auth/magic-link').send({ email: 'ann@example.com' }).expect(202);
    const token = new URL(link.body.devLink).searchParams.get('token');
    await post('/v1/auth/verify').send({ token }).expect(204);
    const second = await post('/v1/auth/verify').send({ token }).expect(401);
    expect(second.headers['content-type']).toContain('application/problem+json');
  });

  it('stores only hashes of tokens', async () => {
    const link = await post('/v1/auth/magic-link').send({ email: 'ann@example.com' }).expect(202);
    const token = new URL(link.body.devLink).searchParams.get('token')!;
    const rows = await ctx.prisma.magicLinkToken.findMany();
    expect(rows[0]!.tokenHash).not.toBe(token);
    expect(rows[0]!.tokenHash).toHaveLength(64);
  });

  it('rejects requests without a session', async () => {
    await get('/v1/me').expect(401);
  });

  it('rejects state-changing requests from another origin (CSRF)', async () => {
    await ctx.http().post('/v1/auth/magic-link').set('Origin', 'https://evil.example').send({ email: 'a@b.co' }).expect(403);
    await ctx.http().post('/v1/auth/magic-link').send({ email: 'a@b.co' }).expect(403);
  });

  it('logs out and invalidates the session', async () => {
    const cookie = await signIn(ctx.http, 'ann@example.com');
    await post('/v1/auth/logout', cookie).expect(204);
    await get('/v1/me', cookie).expect(401);
  });

  it('validates input with the shared contract', async () => {
    const res = await post('/v1/auth/magic-link').send({ email: 'not-an-email' }).expect(422);
    expect(res.body.issues[0].path).toEqual(['email']);
  });

  it('treats forged cookie values as no session (cookie-parser turns "j:..." into objects)', async () => {
    for (const value of ['j:{"a":1}', 'j:["x"]', 'j:123', 'garbage']) {
      const cookie = `fl_session=${encodeURIComponent(value)}`;
      await get('/v1/me', cookie).expect(401);
      await post('/v1/auth/logout', cookie).expect(204);
    }
  });

  it('does not hand out sign-in links outside development and test', async () => {
    const prod = await createTestApp({ NODE_ENV: 'production', TRUST_PROXY_HOPS: '1', FAKE_PROVIDER_SECRET: 'prod-fake-provider-secret-0123456789', FAKE_PROVIDER_WEBHOOK_URL: 'https://api.example.com/v1/webhooks/fake', EDGE_PROXY_SECRET: 'prod-edge-proxy-secret-0123456789' });
    try {
      const res = await prod.http().post('/v1/auth/magic-link').set('Origin', ORIGIN).set('x-edge-proxy-secret', 'prod-edge-proxy-secret-0123456789').send({ email: 'ann@example.com' }).expect(202);
      expect(res.body).toEqual({ sent: true });
    } finally {
      await prod.app.close();
    }
  });
});

describe('configuration', () => {
  it('requires NODE_ENV explicitly, and TRUST_PROXY_HOPS and the webhook secret in production', () => {
    const base = { DATABASE_URL: 'postgresql://localhost/x', REDIS_URL: 'redis://localhost:6379', APP_URL: ORIGIN };
    expect(() => loadEnv({ ...base, NODE_ENV: undefined })).toThrow(/NODE_ENV/);
    expect(() => loadEnv({ ...base, NODE_ENV: 'production', TRUST_PROXY_HOPS: undefined, FAKE_PROVIDER_SECRET: 'prod-fake-provider-secret-0123456789', FAKE_PROVIDER_WEBHOOK_URL: 'https://api.example.com/v1/webhooks/fake', EDGE_PROXY_SECRET: 'prod-edge-proxy-secret-0123456789' })).toThrow(/TRUST_PROXY_HOPS/);
    // The dev default is public (it is in the source): in production it would let anyone forge "payment succeeded".
    expect(() => loadEnv({ ...base, NODE_ENV: 'production', TRUST_PROXY_HOPS: '1', FAKE_PROVIDER_SECRET: undefined, FAKE_PROVIDER_WEBHOOK_URL: 'https://api.example.com/v1/webhooks/fake', EDGE_PROXY_SECRET: 'prod-edge-proxy-secret-0123456789' })).toThrow(/FAKE_PROVIDER_SECRET/);
    // The worker is a separate process in production: "localhost" would deliver webhooks to nowhere.
    expect(() => loadEnv({ ...base, NODE_ENV: 'production', TRUST_PROXY_HOPS: '1', FAKE_PROVIDER_SECRET: 'prod-fake-provider-secret-0123456789', FAKE_PROVIDER_WEBHOOK_URL: undefined, EDGE_PROXY_SECRET: 'prod-edge-proxy-secret-0123456789' })).toThrow(/FAKE_PROVIDER_WEBHOOK_URL/);
    expect(loadEnv({ ...base, NODE_ENV: 'production', TRUST_PROXY_HOPS: '1', FAKE_PROVIDER_SECRET: 'prod-fake-provider-secret-0123456789', FAKE_PROVIDER_WEBHOOK_URL: 'https://api.example.com/v1/webhooks/fake', EDGE_PROXY_SECRET: 'prod-edge-proxy-secret-0123456789' }).TRUST_PROXY_HOPS).toBe(1);
    // Without it the API's public URL would accept forged X-Forwarded-For and per-IP limits could be dodged.
    expect(() => loadEnv({ ...base, NODE_ENV: 'production', TRUST_PROXY_HOPS: '2', FAKE_PROVIDER_SECRET: 'prod-fake-provider-secret-0123456789', FAKE_PROVIDER_WEBHOOK_URL: 'https://api.example.com/v1/webhooks/fake' })).toThrow(/EDGE_PROXY_SECRET/);
    expect(loadEnv({ ...base, NODE_ENV: 'development', TRUST_PROXY_HOPS: undefined }).TRUST_PROXY_HOPS).toBe(0);
  });
});

describe('http caching', () => {
  it('marks authenticated responses as private and uncacheable', async () => {
    const cookie = await signIn(ctx.http, 'ann@example.com');
    for (const res of [await get('/v1/me', cookie).expect(200), await get('/v1/me').expect(401)]) {
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.headers['vary']).toContain('Cookie');
    }
  });
});

describe('funnels', () => {
  it('creates a funnel from the template and lists it', async () => {
    const { cookie, ws, funnel } = await ownerWithFunnel();
    const list = await get(`/v1/workspaces/${ws}/funnels`, cookie).expect(200);
    expect(list.body).toHaveLength(1);
    const detail = await get(`/v1/workspaces/${ws}/funnels/${funnel.id}`, cookie).expect(200);
    expect(detail.body.draft).toEqual(fitnessQuizTemplate);
    expect(detail.body.hasUnpublishedChanges).toBe(true);
  });

  it('rejects a duplicate slug with 409', async () => {
    const { cookie, ws } = await ownerWithFunnel();
    await post(`/v1/workspaces/${ws}/funnels`, cookie).send({ name: 'Again', slug: 'quiz' }).expect(409);
  });

  it('uses optimistic locking on save', async () => {
    const { cookie, ws, funnel } = await ownerWithFunnel();
    const url = `/v1/workspaces/${ws}/funnels/${funnel.id}`;
    const first = await patch(url, cookie).send({ name: 'Tab A', revision: 0 }).expect(200);
    expect(first.body.revision).toBe(1);
    await patch(url, cookie).send({ name: 'Tab B', revision: 0 }).expect(409);
  });

  it('saves a broken draft but refuses to publish it', async () => {
    const { cookie, ws, funnel } = await ownerWithFunnel();
    const url = `/v1/workspaces/${ws}/funnels/${funnel.id}`;
    const broken = { ...fitnessQuizTemplate, routes: fitnessQuizTemplate.routes.filter((r) => r.from !== 'time') };
    await patch(url, cookie).send({ draft: broken, revision: 0 }).expect(200);
    const res = await post(`${url}/publish`, cookie).send({ revision: 1 }).expect(422);
    expect(res.body.issues.map((i: { message: string }) => i.message)).toContain('Step "time" has no default next step');
  });

  it('publishes immutable versions and refuses to publish an unchanged draft', async () => {
    const { cookie, ws, funnel } = await ownerWithFunnel();
    const url = `/v1/workspaces/${ws}/funnels/${funnel.id}`;
    expect((await post(`${url}/publish`, cookie).send({ revision: 0 }).expect(201)).body.version).toBe(1);
    await post(`${url}/publish`, cookie).send({ revision: 0 }).expect(409);

    await patch(url, cookie).send({ name: 'Renamed', revision: 0 }).expect(200);
    expect((await post(`${url}/publish`, cookie).send({ revision: 1 }).expect(201)).body.version).toBe(2);

    const versions = await ctx.prisma.funnelVersion.findMany({ where: { funnelId: funnel.id }, orderBy: { version: 'asc' } });
    expect(versions.map((v) => v.version)).toEqual([1, 2]);
    const detail = await get(url, cookie).expect(200);
    expect(detail.body).toMatchObject({ publishedVersion: 2, hasUnpublishedChanges: false });
  });

  it('answers 422, not 500, for values Postgres cannot store', async () => {
    const { cookie, ws, funnel } = await ownerWithFunnel();
    const url = `/v1/workspaces/${ws}/funnels/${funnel.id}`;
    await post(`/v1/workspaces/${ws}/funnels`, cookie).send({ name: 'a\u0000b', slug: 'nul-1' }).expect(422);
    await patch(url, cookie).send({ name: 'x', revision: 2_147_483_648 }).expect(422);
    await patch(url, cookie).send({ name: 'a\u0000b', revision: 0 }).expect(422);
    const draft = structuredClone(fitnessQuizTemplate);
    draft.steps[0]!.title = 'Goal \ud800';
    await patch(url, cookie).send({ draft, revision: 0 }).expect(422);
    await patch(url, cookie).send({ revision: 0 }).expect(422); // nothing to update
  });

  it('stores names trimmed', async () => {
    const { cookie, ws } = await ownerWithFunnel();
    const res = await post(`/v1/workspaces/${ws}/funnels`, cookie).send({ name: '  Spaced  ', slug: 'spaced' }).expect(201);
    expect(res.body.name).toBe('Spaced');
  });

  it('gives parallel publishes different version numbers', async () => {
    const { cookie, ws, funnel } = await ownerWithFunnel();
    const url = `/v1/workspaces/${ws}/funnels/${funnel.id}/publish`;
    const results = await Promise.all([post(url, cookie).send({ revision: 0 }), post(url, cookie).send({ revision: 0 })]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
  });

  it('refuses to publish a draft the author has not seen', async () => {
    const { cookie, ws, funnel } = await ownerWithFunnel();
    const url = `/v1/workspaces/${ws}/funnels/${funnel.id}`;
    await patch(url, cookie).send({ name: 'Saved in another tab', revision: 0 }).expect(200);
    await post(`${url}/publish`, cookie).send({ revision: 0 }).expect(409);
    await post(`${url}/publish`, cookie).expect(422); // revision is required
    expect(await ctx.prisma.funnelVersion.count()).toBe(0);
  });
});

describe('workspace isolation', () => {
  it('hides other workspaces and their funnels (404, not 403)', async () => {
    const { ws, funnel } = await ownerWithFunnel();
    const bob = await signIn(ctx.http, 'bob@example.com');
    await get(`/v1/workspaces/${ws}/funnels`, bob).expect(404);
    await get(`/v1/workspaces/${ws}/funnels/${funnel.id}`, bob).expect(404);

    // Bob's own workspace does not expose Ann's funnel by id either.
    const bobWs = (await get('/v1/me', bob)).body.workspaces[0].slug;
    await get(`/v1/workspaces/${bobWs}/funnels/${funnel.id}`, bob).expect(404);
    await patch(`/v1/workspaces/${bobWs}/funnels/${funnel.id}`, bob).send({ name: 'x', revision: 0 }).expect(404);
  });

  it('lets viewers read but not write, and keeps the demo workspace read-only', async () => {
    const { ws, funnel } = await ownerWithFunnel();
    const workspace = await ctx.prisma.workspace.findUniqueOrThrow({ where: { slug: ws } });
    const viewer = await signIn(ctx.http, 'viewer@example.com');
    const viewerUser = await ctx.prisma.user.findUniqueOrThrow({ where: { email: 'viewer@example.com' } });
    await ctx.prisma.membership.create({ data: { userId: viewerUser.id, workspaceId: workspace.id, role: 'viewer' } });

    await get(`/v1/workspaces/${ws}/funnels/${funnel.id}`, viewer).expect(200);
    await patch(`/v1/workspaces/${ws}/funnels/${funnel.id}`, viewer).send({ name: 'x', revision: 0 }).expect(403);

    await ctx.prisma.workspace.update({ where: { id: workspace.id }, data: { readOnly: true } });
    const owner = await signIn(ctx.http, 'ann@example.com');
    await post(`/v1/workspaces/${ws}/funnels/${funnel.id}/publish`, owner).send({ revision: 0 }).expect(403);
  });
});

describe('error format', () => {
  const render = (error: unknown) => {
    let sent: { status: number; body: unknown } = { status: 0, body: undefined };
    const res = {
      setHeader: () => res,
      status: (status: number) => ((sent.status = status), res),
      type: () => res,
      json: (body: unknown) => ((sent.body = body), res),
    };
    const host = { switchToHttp: () => ({ getResponse: () => res }) } as unknown as ArgumentsHost;
    new ProblemFilter().catch(error, host);
    return sent;
  };

  it('maps Postgres data exceptions (out of range, NUL byte) to 422 instead of 500', () => {
    const error = new Prisma.PrismaClientKnownRequestError('value out of range', {
      code: 'P2020',
      clientVersion: 'test',
      meta: { driverAdapterError: { cause: { originalCode: '22003' } } },
    });
    expect(render(error)).toMatchObject({ status: 422, body: { title: 'Validation failed' } });
  });

  it('words throttler 429s like the others, without the class name', () => {
    const { status, body } = render(new ThrottlerException());
    expect(status).toBe(429);
    expect(body).toMatchObject({ title: 'Too many requests', detail: 'Too many requests. Try again later.' });
  });
});

describe('funnel templates and copies', () => {
  it('a new funnel starts from the fitness quiz or a blank one; a copy takes the draft under a free address', async () => {
    const { cookie, ws, funnel } = await ownerWithFunnel();
    const blank = (await post(`/v1/workspaces/${ws}/funnels`, cookie).send({ name: 'Meditation', slug: 'meditation', template: 'blank' }).expect(201)).body;
    expect(blank.draft.steps.map((s: { type: string }) => s.type)).toEqual(['single', 'email', 'paywall']);

    await patch(`/v1/workspaces/${ws}/funnels/${funnel.id}`, cookie).send({ name: 'Quiz', revision: 0, draft: { ...fitnessQuizTemplate, theme: { primary: '#ff0066', radius: 4 } } }).expect(200);
    const copy = (await post(`/v1/workspaces/${ws}/funnels/${funnel.id}/duplicate`, cookie).expect(201)).body;
    expect(copy).toMatchObject({ name: 'Quiz (copy)', slug: 'quiz-copy', publishedVersion: null, draft: { theme: { primary: '#ff0066' } } });
    const again = (await post(`/v1/workspaces/${ws}/funnels/${funnel.id}/duplicate`, cookie).expect(201)).body;
    expect(again.slug).toBe('quiz-copy-2');
    const variant = (await post(`/v1/workspaces/${ws}/funnels/${funnel.id}/duplicate`, cookie).send({ as: 'variant' }).expect(201)).body;
    expect(variant).toMatchObject({ name: 'Quiz (variant B)', slug: 'quiz-variant-b' });
    await post(`/v1/workspaces/${ws}/funnels/${funnel.id}/duplicate`, cookie).send({ as: 'other' }).expect(400);
  });
});

describe('funnel report and versions', () => {
  it('drop-off per live step (unique visitors over the whole range), with checkouts; published versions load back', async () => {
    const { cookie, ws, funnel } = await ownerWithFunnel();
    const base = `/v1/workspaces/${ws}/funnels/${funnel.id}`;
    expect((await get(`${base}/report?from=2026-12-01&to=2026-12-07`, cookie).expect(200)).body).toMatchObject({ version: null, steps: [] });
    await post(`${base}/publish`, cookie).send({ revision: 0 }).expect(201);
    const visitors = Array.from({ length: 20 }, () => crypto.randomUUID());
    const view = (visitorId: string, stepId: string, d: string) => ({
      id: crypto.randomUUID(), visitorId, funnelId: funnel.id, version: 1, name: 'step_view', stepId, occurredAt: new Date(`${d}T10:00:00Z`),
    });
    await ctx.prisma.event.createMany({
      data: [
        ...visitors.slice(0, 10).map((v) => view(v, 'goal', '2026-12-01')),
        // Two of them come back the next day: still 13 unique visitors over the range, not 15.
        ...visitors.slice(8, 13).map((v) => view(v, 'goal', '2026-12-02')),
        ...visitors.slice(8, 14).map((v) => view(v, 'focus', '2026-12-02')),
        ...visitors.slice(14, 20).map((v) => view(v, 'goal', '2026-12-09')), // outside the range
      ],
    });
    const at = new Date('2026-12-03T12:00:00Z');
    for (const status of ['open', 'completed'] as const) {
      await ctx.prisma.checkout.create({
        data: { id: crypto.randomUUID(), funnelId: funnel.id, version: 1, planId: 'monthly', email: 'a@example.com', provider: 'fake', providerRef: crypto.randomUUID(), url: 'https://x', status, createdAt: at },
      });
    }
    const report = (await get(`${base}/report?from=2026-12-01&to=2026-12-07`, cookie).expect(200)).body;
    expect(report.steps[0]).toMatchObject({ stepId: 'goal', type: 'single', visitors: 13 });
    expect(report.steps.find((s: { stepId: string }) => s.stepId === 'focus').visitors).toBe(6);
    expect(report).toMatchObject({ version: 1, checkoutStarts: 2, purchases: 1 });
    await get(`${base}/report?from=2026-12-07&to=2026-12-01`, cookie).expect(400);
    await get(`${base}/report?from=2026-01-01&to=2026-12-01`, cookie).expect(400);
    await get(`${base}/report?from=yesterday&to=2026-12-01`, cookie).expect(400);
    await get(`${base}/report?from=2026-02-31&to=2026-03-05`, cookie).expect(400);
    expect(report.steps[0].previous).toBeNull();
    expect(report.steps.find((s: { stepId: string }) => s.stepId === 'focus').previous).toBeNull(); // a merge of two branches
    expect(report.steps.find((s: { stepId: string }) => s.stepId === 'time').previous).toBe('focus');

    // Versions: newest first, the live one marked; one loads back with its thank-you copy.
    const draft = { ...fitnessQuizTemplate, thankYou: { title: 'Welcome aboard', steps: [{ title: 'Open the app', text: '' }] } };
    const { revision } = (await get(base, cookie).expect(200)).body;
    const saved = await patch(base, cookie).send({ revision, draft }).expect(200);
    await post(`${base}/publish`, cookie).send({ revision: saved.body.revision }).expect(201);
    const versions = (await get(`${base}/versions`, cookie).expect(200)).body;
    expect(versions.map((v: { version: number; live: boolean }) => [v.version, v.live])).toEqual([[2, true], [1, false]]);
    expect((await get(`${base}/versions/2`, cookie).expect(200)).body.thankYou.title).toBe('Welcome aboard');
    expect((await get(`${base}/versions/1`, cookie).expect(200)).body.thankYou).toBeUndefined();
    await get(`${base}/versions/99999999999`, cookie).expect(404);
  });
});
