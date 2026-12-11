import { randomUUID } from 'node:crypto';
import { bucket, pickByWeight } from '@funnel-lab/stats';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { RollupService } from '../src/analytics/rollup.service';
import { WebhookProcessor } from '../src/payments/webhook-processor';
import { fakeSignature } from '../src/payments/fake/fake-provider.service';
import { createTestApp, ORIGIN, resetDb, signIn, testEnv } from './app';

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

const post = (path: string) => ctx.http().post(path).set('Origin', ORIGIN);

async function publishedFunnel(email = 'owner@example.com') {
  const cookie = await signIn(ctx.http, email);
  const ws = (await ctx.http().get('/v1/me').set('Cookie', cookie)).body.workspaces[0].slug as string;
  const created = await post(`/v1/workspaces/${ws}/funnels`).set('Cookie', cookie).send({ name: 'Quiz', slug: 'quiz' }).expect(201);
  await post(`/v1/workspaces/${ws}/funnels/${created.body.id}/publish`).set('Cookie', cookie).send({ revision: 0 }).expect(201);
  const funnelId = created.body.id as string;
  return { ws, cookie, funnelId, base: `/v1/workspaces/${ws}/funnels/${funnelId}` };
}

const abTest = {
  key: 'paywall-copy',
  variants: [
    { key: 'A', weight: 50, copy: {} },
    { key: 'B', weight: 50, copy: { headline: 'Your plan is ready. Start today.' } },
  ],
};

function event(funnelId: string, visitorId: string, name: string, extra: object = {}) {
  return { id: randomUUID(), visitorId, funnelId, version: 1, name, occurredAt: new Date().toISOString(), ...extra };
}
const sendEvents = (events: object[]) => post('/v1/public/events').send({ events }).expect(202);
const exposure = (funnelId: string, visitorId: string, experiment: string, variant: string) =>
  event(funnelId, visitorId, 'exposure', { stepId: 'paywall', props: { experiment, variant } });

/** A visitor buys with their visitor id: checkout → test card → webhook processed. */
async function buy(funnelId: string, visitorId: string) {
  const { body } = await post('/v1/public/checkout')
    .set('Idempotency-Key', randomUUID())
    .send({ funnelId, version: 1, planId: 'monthly', email: 'buyer@example.com', visitorId })
    .expect(201);
  await post(`/v1/fake-provider/sessions/${(body.url as string).split('/').pop()}/complete`).send({ outcome: 'paid' }).expect(200);
  const deliveries = await ctx.prisma.outboxMessage.findMany({ where: { name: 'fake-provider.deliver', dispatchedAt: null } });
  await ctx.prisma.outboxMessage.updateMany({ where: { name: 'fake-provider.deliver' }, data: { dispatchedAt: new Date() } });
  for (const d of deliveries) {
    const raw = JSON.stringify((d.payload as { event: object }).event);
    const ts = Math.floor(Date.now() / 1000);
    await ctx.http().post('/v1/webhooks/fake').set('Content-Type', 'application/json').set('Fake-Signature', `ts=${ts};h1=${fakeSignature(testEnv().FAKE_PROVIDER_SECRET, ts, raw)}`).send(raw).expect(200);
  }
  for (const row of await ctx.prisma.webhookInbox.findMany({ where: { status: 'received' } })) {
    await ctx.app.get(WebhookProcessor).process(row.id, { attempt: 1, final: false });
  }
}

describe('experiments', () => {
  it('lifecycle: draft → running (one per funnel) → stopped; assignment is deterministic and follows the status', async () => {
    const { cookie, funnelId, base } = await publishedFunnel();
    await post(`${base}/experiments`).set('Cookie', cookie).send({ ...abTest, variants: [{ key: 'A', weight: 50 }, { key: 'B', weight: 40 }] }).expect(422);
    const exp = (await post(`${base}/experiments`).set('Cookie', cookie).send(abTest).expect(201)).body;
    const other = (await post(`${base}/experiments`).set('Cookie', cookie).send({ ...abTest, key: 'other' }).expect(201)).body;
    await post(`${base}/experiments`).set('Cookie', cookie).send(abTest).expect(409); // key taken

    const visitorId = randomUUID();
    const assign = () => post('/v1/public/assign').send({ funnelId, visitorId }).expect(200);
    expect((await assign()).body).toEqual({ experiment: null }); // draft: nobody is in it

    // Two starts at once on two tests: exactly one wins.
    const starts = await Promise.all([exp, other].map((e) => post(`${base}/experiments/${e.id}/start`).set('Cookie', cookie)));
    expect(starts.map((r) => r.status).sort()).toEqual([200, 409]);
    const running = starts.find((r) => r.status === 200)!.body;

    const first = (await assign()).body.experiment;
    expect(first.id).toBe(running.id);
    expect((await assign()).body.experiment).toEqual(first); // same visitor, same variant
    expect(first.variant).toBe('AB'[pickByWeight(bucket(visitorId, running.id), abTest.variants)]);

    await post(`${base}/experiments/${running.id}/stop`).set('Cookie', cookie).expect(200);
    await post(`${base}/experiments/${running.id}/start`).set('Cookie', cookie).expect(409); // a stopped test stays stopped
    expect((await assign()).body).toEqual({ experiment: null });
  });

  it('an exposure puts the visitor into the test once; forged arms and tests that are not running are ignored', async () => {
    const { cookie, funnelId, base } = await publishedFunnel();
    const exp = (await post(`${base}/experiments`).set('Cookie', cookie).send(abTest).expect(201)).body;
    const visitorId = randomUUID();
    await sendEvents([exposure(funnelId, visitorId, exp.id, 'A')]); // draft: ignored
    expect(await ctx.prisma.assignment.count()).toBe(0);

    await post(`${base}/experiments/${exp.id}/start`).set('Cookie', cookie).expect(200);
    const { variant } = (await post('/v1/public/assign').send({ funnelId, visitorId })).body.experiment;
    const wrong = variant === 'A' ? 'B' : 'A';
    await sendEvents([exposure(funnelId, visitorId, exp.id, wrong), exposure(funnelId, randomUUID(), randomUUID(), 'A')]);
    expect(await ctx.prisma.assignment.count()).toBe(0);

    await sendEvents([exposure(funnelId, visitorId, exp.id, variant), exposure(funnelId, visitorId, exp.id, variant)]);
    await sendEvents([exposure(funnelId, visitorId, exp.id, variant)]);
    expect(await ctx.prisma.assignment.findMany()).toMatchObject([{ visitorId, variant }]);

    // A phone clock 4 minutes fast: the exposure is stored at server time, so a purchase right after it still counts.
    const fast = randomUUID();
    const arm = (await post('/v1/public/assign').send({ funnelId, visitorId: fast })).body.experiment.variant;
    await sendEvents([{ ...exposure(funnelId, fast, exp.id, arm), occurredAt: new Date(Date.now() + 4 * 60_000).toISOString() }]);
    expect((await ctx.prisma.assignment.findUniqueOrThrow({ where: { experimentId_visitorId: { experimentId: exp.id, visitorId: fast } } })).assignedAt.getTime()).toBeLessThanOrEqual(Date.now());

    // One page shows one paywall: a batch stuffed with exposures for minted visitor ids is cut off.
    const minted = await Promise.all(Array.from({ length: 10 }, async () => {
      const v = randomUUID();
      return exposure(funnelId, v, exp.id, (await post('/v1/public/assign').send({ funnelId, visitorId: v })).body.experiment.variant);
    }));
    expect((await sendEvents(minted)).body.accepted).toBe(2);
  });

  it('results: exposed visitors and their confirmed purchases per arm, compared with the control', async () => {
    const { cookie, funnelId, base } = await publishedFunnel();
    const exp = (await post(`${base}/experiments`).set('Cookie', cookie).send(abTest).expect(201)).body;
    await post(`${base}/experiments/${exp.id}/start`).set('Cookie', cookie).expect(200);

    const visitors = Array.from({ length: 40 }, () => randomUUID());
    const arms = await Promise.all(visitors.map(async (v) => (await post('/v1/public/assign').send({ funnelId, visitorId: v })).body.experiment.variant as string));
    await Promise.all(visitors.map((v, i) => sendEvents([exposure(funnelId, v, exp.id, arms[i]!)]))); // one page, one batch
    // Two buyers in B, none in A; plus one buyer who was never exposed (must not count anywhere).
    const buyersB = visitors.filter((_, i) => arms[i] === 'B').slice(0, 2);
    for (const v of [...buyersB, randomUUID()]) await buy(funnelId, v);

    const [result] = (await ctx.http().get(`${base}/experiments`).set('Cookie', cookie).expect(200)).body;
    const [a, b] = result.results.variants;
    expect(a.visitors + b.visitors).toBe(40);
    expect(a).toMatchObject({ key: 'A', purchases: 0, vsControl: null });
    expect(b).toMatchObject({ key: 'B', purchases: 2, checkoutStarts: 2 });
    expect(b.vsControl.diff).toBeCloseTo(2 / b.visitors, 10);
    expect(b.vsControl.pValue).toBeGreaterThan(0.05); // 2 sales in 20 visitors proves nothing
    expect(result.results.srmPValue).toBeGreaterThan(0.001);
    expect(result.results.neededPerVariant).toBeNull(); // control has no sales yet: no baseline to plan from
  });

  it('only owners of the workspace manage tests', async () => {
    const { funnelId, base } = await publishedFunnel();
    const stranger = await signIn(ctx.http, 'stranger@example.com');
    await ctx.http().get(`${base}/experiments`).set('Cookie', stranger).expect(404);
    const strangerWs = (await ctx.http().get('/v1/me').set('Cookie', stranger)).body.workspaces[0].slug;
    await post(`/v1/workspaces/${strangerWs}/funnels/${funnelId}/experiments`).set('Cookie', stranger).send(abTest).expect(404);
  });
});

describe('daily rollup', () => {
  it('recounts only the days that got new events, counts unique visitors, and is idempotent', async () => {
    const { cookie, funnelId, base } = await publishedFunnel();
    const rollup = ctx.app.get(RollupService);
    const yesterday = new Date(Date.now() - 24 * 3600_000).toISOString();
    const [v1, v2] = [randomUUID(), randomUUID()];
    await sendEvents([
      event(funnelId, v1, 'step_view', { stepId: 'goal' }),
      event(funnelId, v1, 'step_view', { stepId: 'goal' }), // same visitor twice: one visitor
      event(funnelId, v2, 'step_view', { stepId: 'goal' }),
      event(funnelId, v2, 'step_view', { stepId: 'paywall' }),
      event(funnelId, v1, 'step_view', { stepId: 'goal', occurredAt: yesterday }),
    ]);
    expect((await rollup.run(0)).days).toBe(2);
    const daily = async () => (await ctx.http().get(`${base}/daily?days=2`).set('Cookie', cookie).expect(200)).body;
    expect((await daily()).map((d: any) => [d.visitors, d.paywallViews])).toEqual([[1, 0], [2, 1]]);

    expect((await rollup.run(0)).days).toBe(0); // nothing new
    // A late event for yesterday from another visitor: yesterday is recounted, today is untouched.
    await sendEvents([event(funnelId, randomUUID(), 'step_view', { stepId: 'goal', occurredAt: yesterday })]);
    expect((await rollup.run(0)).days).toBe(1);
    expect((await daily()).map((d: any) => d.visitors)).toEqual([2, 2]);
  });

  it('an event without a step is refused, and even one in the table cannot jam the rollup', async () => {
    const { cookie, funnelId, base } = await publishedFunnel();
    const res = await sendEvents([event(funnelId, randomUUID(), 'step_view')]);
    expect(res.body).toEqual({ accepted: 0, rejected: 1 });
    // Written before this check existed (or by hand): the rollup must still work.
    await ctx.prisma.event.create({ data: { id: randomUUID(), visitorId: randomUUID(), funnelId, version: 1, name: 'step_view', occurredAt: new Date() } });
    await sendEvents([event(funnelId, randomUUID(), 'step_view', { stepId: 'goal' })]);
    await ctx.app.get(RollupService).run(0);
    const today = (await ctx.http().get(`${base}/daily?days=1`).set('Cookie', cookie).expect(200)).body[0];
    expect(today.visitors).toBe(1);
  });
});
