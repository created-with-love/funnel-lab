import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { fitnessQuizTemplate } from '@funnel-lab/contracts';
import { createTestApp, ORIGIN, resetDb, signIn } from './app';

let ctx: Awaited<ReturnType<typeof createTestApp>>;

beforeAll(async () => {
  ctx = await createTestApp();
});
afterAll(async () => {
  await ctx.app.close();
});
beforeEach(async () => {
  await resetDb(ctx.prisma);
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
    await get('/readyz').expect(200, { status: 'ok' });
  });
});

describe('auth', () => {
  it('signs in with a magic link and creates a personal workspace', async () => {
    const cookie = await signIn(ctx.http, 'Ann@Example.com');
    const me = await get('/v1/me', cookie).expect(200);
    expect(me.body.email).toBe('ann@example.com');
    expect(me.body.workspaces).toHaveLength(1);
    expect(me.body.workspaces[0]).toMatchObject({ role: 'owner', readOnly: false });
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
    const res = await post(`${url}/publish`, cookie).expect(422);
    expect(res.body.issues.map((i: { message: string }) => i.message)).toContain('Step "time" has no default next step');
  });

  it('publishes immutable versions and refuses to publish an unchanged draft', async () => {
    const { cookie, ws, funnel } = await ownerWithFunnel();
    const url = `/v1/workspaces/${ws}/funnels/${funnel.id}`;
    expect((await post(`${url}/publish`, cookie).expect(201)).body.version).toBe(1);
    await post(`${url}/publish`, cookie).expect(409);

    await patch(url, cookie).send({ name: 'Renamed', revision: 0 }).expect(200);
    expect((await post(`${url}/publish`, cookie).expect(201)).body.version).toBe(2);

    const versions = await ctx.prisma.funnelVersion.findMany({ where: { funnelId: funnel.id }, orderBy: { version: 'asc' } });
    expect(versions.map((v) => v.version)).toEqual([1, 2]);
    const detail = await get(url, cookie).expect(200);
    expect(detail.body).toMatchObject({ publishedVersion: 2, hasUnpublishedChanges: false });
  });

  it('gives parallel publishes different version numbers', async () => {
    const { cookie, ws, funnel } = await ownerWithFunnel();
    const url = `/v1/workspaces/${ws}/funnels/${funnel.id}/publish`;
    const results = await Promise.all([post(url, cookie), post(url, cookie)]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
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
    await post(`/v1/workspaces/${ws}/funnels/${funnel.id}/publish`, owner).expect(403);
  });
});
