import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { OutboxRelay } from '../src/worker/outbox.relay';
import { createTestApp, createTestWorker, ORIGIN, resetDb } from './app';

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

async function sandbox(cookie?: string) {
  const req = ctx.http().post('/v1/auth/sandbox').set('Origin', ORIGIN);
  if (cookie) void req.set('Cookie', cookie);
  const res = await req.expect(200);
  if (!res.headers['set-cookie']) return { cookie: cookie!, ws: res.body.workspace as string };
  return { cookie: res.headers['set-cookie']![0]!.split(';')[0]!, ws: res.body.workspace as string };
}

describe('demo sandboxes', () => {
  it('each visitor gets their own editable copy of the demo, with a running A/B test', async () => {
    const a = await sandbox();
    const b = await sandbox();
    expect(a.ws).not.toBe(b.ws);

    const me = (await ctx.http().get('/v1/me').set('Cookie', a.cookie).expect(200)).body;
    expect(me.workspaces).toEqual([expect.objectContaining({ slug: a.ws, role: 'owner', readOnly: false, expiresAt: expect.any(String) })]);
    const funnels = (await ctx.http().get(`/v1/workspaces/${a.ws}/funnels`).set('Cookie', a.cookie).expect(200)).body;
    expect(funnels.map((f: { slug: string }) => f.slug).sort()).toEqual(['fitness-quiz', 'fitness-quiz-short', 'fitness-quiz-yearly']);
    // The sample ended test: two runs, revenue compared (enough payers in each group), A kept.
    const tests = (await ctx.http().get(`/v1/workspaces/${a.ws}/experiments`).set('Cookie', a.cookie).expect(200)).body as { id: string; name: string }[];
    const sample = (await ctx.http().get(`/v1/workspaces/${a.ws}/experiments/${tests.find((t) => t.name.includes('sample data'))!.id}`).set('Cookie', a.cookie).expect(200)).body;
    expect(sample).toMatchObject({ status: 'ended', winner: null, metric: 'revenue', run: 2, history: [expect.objectContaining({ run: 1 })] });
    expect(sample.results.variants[1].vsControl).not.toBeNull();
    // History in order, and the drop-off report has visits and checkouts in the default 7 days.
    const full = (await ctx.http().get(`/v1/workspaces/${a.ws}/funnels`).set('Cookie', a.cookie).expect(200)).body.find((f: { slug: string }) => f.slug === 'fitness-quiz');
    const versions = (await ctx.http().get(`/v1/workspaces/${a.ws}/funnels/${full.id}/versions`).set('Cookie', a.cookie).expect(200)).body;
    expect(Date.parse(versions[0].publishedAt)).toBeGreaterThan(Date.parse(versions[1].publishedAt));
    const day = (n: number) => new Date(Date.now() - n * 24 * 3600_000).toISOString().slice(0, 10);
    const report = (await ctx.http().get(`/v1/workspaces/${a.ws}/funnels/${full.id}/report?from=${day(7)}&to=${day(1)}`).set('Cookie', a.cookie).expect(200)).body;
    expect(report.steps[0].visitors).toBeGreaterThan(0);
    expect(report.checkoutStarts).toBeGreaterThan(report.purchases);
    expect(report.purchases).toBeGreaterThan(0);
    const test = tests.find((t) => t.name === 'Short quiz vs full quiz')!;
    expect(test).toMatchObject({ name: 'Short quiz vs full quiz', status: 'running' });

    // Owner rights in their own sandbox, nothing in someone else's.
    await ctx.http().post(`/v1/workspaces/${a.ws}/experiments/${test.id}/pause`).set('Origin', ORIGIN).set('Cookie', a.cookie).expect(200);
    await ctx.http().get(`/v1/workspaces/${b.ws}/experiments`).set('Cookie', a.cookie).expect(404);
    // Its funnels are live for visitors too.
    await ctx.http().get(`/v1/public/funnels/${a.ws}/fitness-quiz`).expect(200);
  });

  it('expired sandboxes are deleted with everything in them, other workspaces stay', async () => {
    const old = await sandbox();
    const fresh = await sandbox();
    // A visit and a checkout on the old sandbox's funnel: they carry only a funnel id, no foreign key.
    const funnel = await ctx.prisma.funnel.findFirstOrThrow({ where: { workspace: { slug: old.ws } } });
    await ctx.prisma.dailyFunnelStat.create({ data: { funnelId: funnel.id, day: new Date('2020-01-01'), stepId: 'goal', views: 3 } });
    await ctx.prisma.checkout.create({
      data: { id: crypto.randomUUID(), funnelId: funnel.id, version: 1, planId: 'monthly', email: 'a@b.co', provider: 'fake', providerRef: 'x', url: 'https://x.test' },
    });
    await ctx.prisma.workspace.update({ where: { slug: old.ws }, data: { expiresAt: new Date(Date.now() - 1000) } });
    const worker = await createTestWorker();
    try {
      await worker.get(OutboxRelay).cleanup(); // the hourly housekeeping job
    } finally {
      await worker.close();
    }

    expect(await ctx.prisma.workspace.findUnique({ where: { slug: old.ws } })).toBeNull();
    expect(await ctx.prisma.workspace.findUnique({ where: { slug: fresh.ws } })).not.toBeNull();
    expect(await ctx.prisma.experiment.count()).toBe(2); // only the fresh sandbox's tests (running + sample ended)
    expect(await ctx.prisma.checkout.count({ where: { funnelId: funnel.id } })).toBe(0);
    expect(await ctx.prisma.dailyFunnelStat.count({ where: { funnelId: funnel.id } })).toBe(0);
    expect(await ctx.prisma.subscription.count({ where: { checkout: { funnelId: funnel.id } } })).toBe(0);
    await ctx.http().get('/v1/me').set('Cookie', old.cookie).expect(401); // its user and session are gone
    await ctx.http().get('/v1/me').set('Cookie', fresh.cookie).expect(200);
  });

  it('clicking again returns the same sandbox; one client cannot use up the cap', async () => {
    const first = await sandbox();
    const again = await sandbox(first.cookie);
    expect(again.ws).toBe(first.ws);
    expect(await ctx.prisma.workspace.count()).toBe(1);

    for (let i = 1; i < 5; i++) await sandbox(); // 5 a day from one IP (the per-minute throttle is off in tests)
    const res = await ctx.http().post('/v1/auth/sandbox').set('Origin', ORIGIN).expect(503);
    expect(res.body.detail).toMatch(/enough demo workspaces/);
  });
});
