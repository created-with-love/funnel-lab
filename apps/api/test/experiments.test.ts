import { randomUUID } from 'node:crypto';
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

function event(funnelId: string, visitorId: string, name: string, extra: object = {}) {
  return { id: randomUUID(), visitorId, funnelId, version: 1, name, occurredAt: new Date().toISOString(), ...extra };
}
const sendEvents = (events: object[]) => post('/v1/public/events').send({ events }).expect(202);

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

/** Two published funnels from the same template (same first step): the entry funnel and a challenger. */
async function twoFunnels() {
  const entry = await publishedFunnel();
  const created = await post(`/v1/workspaces/${entry.ws}/funnels`).set('Cookie', entry.cookie).send({ name: 'Quiz B', slug: 'quiz-b' }).expect(201);
  await post(`/v1/workspaces/${entry.ws}/funnels/${created.body.id}/publish`).set('Cookie', entry.cookie).send({ revision: 0 }).expect(201);
  const tests = `/v1/workspaces/${entry.ws}/experiments`;
  const settings = (over: object = {}) => ({
    name: 'Short vs long',
    traffic: 100,
    variants: [
      { key: 'A', funnelId: entry.funnelId, weight: 50 },
      { key: 'B', funnelId: created.body.id as string, weight: 50 },
    ],
    conditions: [],
    ...over,
  });
  return { ...entry, challengerId: created.body.id as string, tests, settings };
}

const assign = (funnelId: string, visitorId: string, body: object = {}, country?: string) => {
  const req = post('/v1/public/experiments/assign');
  if (country) req.set('x-visitor-country', country);
  return req.send({ funnelId, visitorId, answer: ['build-muscle'], ...body }).expect(200);
};

describe('experiments', () => {
  it('lifecycle: draft → running (one per entry funnel) ⇄ paused; edits and deletes follow the status', async () => {
    const { cookie, funnelId, tests, settings } = await twoFunnels();
    const as = (req: ReturnType<typeof post>) => req.set('Cookie', cookie);
    await as(post(tests)).send(settings({ variants: [{ key: 'A', funnelId, weight: 50 }, { key: 'B', funnelId, weight: 40 }] })).expect(422);
    const exp = (await as(post(tests)).send(settings()).expect(201)).body;
    expect(exp).toMatchObject({ status: 'draft', participants: 0, entryStep: { id: 'goal' } });
    const other = (await as(post(tests)).send(settings({ name: 'Other' })).expect(201)).body;

    const visitor = randomUUID();
    expect((await assign(funnelId, visitor)).body).toEqual({ experiment: null }); // draft: nobody is in it
    expect((await ctx.http().get(`/v1/public/experiments/running?funnelId=${funnelId}`).expect(200)).body).toEqual({ running: false });

    // Two starts at once on two tests of the same entry funnel: exactly one wins.
    const starts = await Promise.all([exp, other].map((e) => as(post(`${tests}/${e.id}/start`))));
    expect(starts.map((r) => r.status).sort()).toEqual([200, 409]);
    const [runningId, otherId] = starts[0]!.status === 200 ? [exp.id, other.id] : [other.id, exp.id];
    expect((await ctx.http().get(`/v1/public/experiments/running?funnelId=${funnelId}`).expect(200)).body).toEqual({ running: true });

    await as(ctx.http().patch(`${tests}/${runningId}`).set('Origin', ORIGIN)).send(settings({ traffic: 50 })).expect(409); // pause first
    await as(ctx.http().delete(`${tests}/${runningId}`).set('Origin', ORIGIN)).expect(409);
    await as(post(`${tests}/${runningId}/pause`)).expect(200);
    // Paused: traffic and conditions change in place; new groups start the test over (the sample would be mixed).
    const edited = (await as(ctx.http().patch(`${tests}/${runningId}`).set('Origin', ORIGIN)).send(settings({ traffic: 50, conditions: [{ type: 'utm', param: 'utm_source', value: 'test' }] })).expect(200)).body;
    expect(edited).toMatchObject({ status: 'paused', traffic: 50 });
    const regrouped = settings({ variants: [{ key: 'A', funnelId, weight: 70 }, settings().variants[1]!] });
    regrouped.variants[1] = { ...regrouped.variants[1]!, weight: 30 };
    await ctx.prisma.assignment.create({ data: { experimentId: runningId, visitorId: randomUUID(), variant: 'A' } });
    const restarted = (await as(ctx.http().patch(`${tests}/${runningId}`).set('Origin', ORIGIN)).send(regrouped).expect(200)).body;
    // A new run: participants count from zero, the earlier run is kept with its settings and results.
    expect(restarted).toMatchObject({ status: 'draft', startedAt: null, participants: 0, run: 2 });
    expect(restarted.history).toEqual([expect.objectContaining({ run: 1, traffic: 50 })]);
    expect(restarted.history[0].results.variants[0]).toMatchObject({ key: 'A', visitors: 1 });
    expect(await ctx.prisma.assignment.count({ where: { experimentId: runningId } })).toBe(1); // nothing deleted
    expect(restarted.variants.map((v: { weight: number }) => v.weight)).toEqual([70, 30]);
    // A draft can change anything.
    await as(ctx.http().patch(`${tests}/${otherId}`).set('Origin', ORIGIN)).send(regrouped).expect(200);

    const list = (await as(ctx.http().get(tests)).expect(200)).body as { id: string; status: string }[];
    expect(list.map((e) => e.status).sort()).toEqual(['draft', 'draft']);
    await as(ctx.http().delete(`${tests}/${runningId}`).set('Origin', ORIGIN)).expect(204);
    await as(ctx.http().get(`${tests}/${runningId}`)).expect(404);
  });

  it('assignment: stored once, deterministic, by weight and traffic share; group B continues in its own funnel', async () => {
    const { cookie, funnelId, challengerId, tests, settings } = await twoFunnels();
    const exp = (await post(tests).set('Cookie', cookie).send(settings({ traffic: 60 })).expect(201)).body;
    await post(`${tests}/${exp.id}/start`).set('Cookie', cookie).expect(200);

    const groups = { A: 0, B: 0, none: 0 };
    for (let i = 0; i < 300; i++) {
      const visitor = randomUUID();
      const { experiment } = (await assign(funnelId, visitor)).body;
      groups[(experiment?.variant ?? 'none') as keyof typeof groups]++;
      if (experiment?.variant === 'B') {
        // The answer "build-muscle" leads from the shared first step to "focus" in the challenger's graph.
        expect(experiment.next).toMatchObject({ funnelId: challengerId, slug: 'quiz-b', version: 1, stepId: 'focus' });
      }
      if (experiment?.variant === 'A') expect(experiment.next).toBeNull();
      if (i < 20) expect((await assign(funnelId, visitor)).body).toEqual({ experiment }); // same answer again
    }
    expect(groups.none / 300).toBeGreaterThan(0.3); // ~40 % stay out
    expect(groups.none / 300).toBeLessThan(0.5);
    // ~180 visitors in the test: one standard deviation of this gap is ~0.075, so 0.3 fails about once in 15 000 runs
    // (0.2 failed about once in 150, and did in CI). A broken split (everyone in one group) still gives 1.
    expect(Math.abs(groups.A - groups.B) / (groups.A + groups.B)).toBeLessThan(0.3);
    expect(await ctx.prisma.assignment.count()).toBe(groups.A + groups.B);
  }, 30_000); // 320 requests in a row: a statistical check needs a sample, CI runners are slower than a laptop

  it('conditions: UTM tag, country and first answer must all hold; a visitor already in the test keeps the group', async () => {
    const { cookie, funnelId, tests, settings } = await twoFunnels();
    const conditions = [
      { type: 'utm', param: 'utm_source', value: 'test' },
      { type: 'country', countries: ['US', 'CA'] },
      { type: 'answer', optionIds: ['lose-weight'] },
    ];
    const exp = (await post(tests).set('Cookie', cookie).send(settings({ conditions })).expect(201)).body;
    await post(`${tests}/${exp.id}/start`).set('Cookie', cookie).expect(200);

    const good = { answer: ['lose-weight'], utm: { utm_source: 'TEST' } };
    const v = randomUUID();
    expect((await assign(funnelId, v, good, 'US')).body.experiment).not.toBeNull();
    expect((await assign(funnelId, randomUUID(), good)).body.experiment).toBeNull(); // unknown country
    expect((await assign(funnelId, randomUUID(), good, 'DE')).body.experiment).toBeNull();
    expect((await assign(funnelId, randomUUID(), { ...good, utm: {} }, 'US')).body.experiment).toBeNull();
    expect((await assign(funnelId, randomUUID(), { ...good, answer: ['build-muscle'] }, 'US')).body.experiment).toBeNull();
    // Already in: the stored group wins, whatever this request says.
    expect((await assign(funnelId, v, {}, 'DE')).body.experiment).not.toBeNull();
    expect(await ctx.prisma.assignment.count()).toBe(1);
  });

  it('a start is refused until every funnel is published and opens with the same first step', async () => {
    const { ws, cookie, funnelId, tests, settings } = await twoFunnels();
    const draftOnly = (await post(`/v1/workspaces/${ws}/funnels`).set('Cookie', cookie).send({ name: 'Quiz C', slug: 'quiz-c' }).expect(201)).body;
    const unpublished = (await post(tests).set('Cookie', cookie).send(settings({ variants: [{ key: 'A', funnelId, weight: 50 }, { key: 'B', funnelId: draftOnly.id, weight: 50 }] })).expect(201)).body;
    expect((await post(`${tests}/${unpublished.id}/start`).set('Cookie', cookie).expect(409)).body.detail).toMatch(/publish "Quiz C"/);

    // Quiz C changes its first step's options, then publishes: it can no longer share the first step.
    const detail = (await ctx.http().get(`/v1/workspaces/${ws}/funnels/${draftOnly.id}`).set('Cookie', cookie).expect(200)).body;
    const draft = structuredClone(detail.draft);
    draft.steps[0].options[0].id = 'get-lean';
    draft.routes = draft.routes.map((r: { when?: { optionId: string } }) => (r.when?.optionId === 'lose-weight' ? { ...r, when: { optionId: 'get-lean' } } : r));
    const saved = (await ctx.http().patch(`/v1/workspaces/${ws}/funnels/${draftOnly.id}`).set('Origin', ORIGIN).set('Cookie', cookie).send({ draft, revision: detail.revision }).expect(200)).body;
    await post(`/v1/workspaces/${ws}/funnels/${draftOnly.id}/publish`).set('Cookie', cookie).send({ revision: saved.revision }).expect(201);
    expect((await post(`${tests}/${unpublished.id}/start`).set('Cookie', cookie).expect(409)).body.detail).toMatch(/same first step/);

    // An answer condition must name an option the first step has.
    const ghost = (await post(tests).set('Cookie', cookie).send(settings({ conditions: [{ type: 'answer', optionIds: ['fly'] }] })).expect(201)).body;
    expect((await post(`${tests}/${ghost.id}/start`).set('Cookie', cookie).expect(409)).body.detail).toMatch(/options/);
  });

  it('results split subscribed into trials and paid, and compare the metric chosen before the start', async () => {
    const { cookie, funnelId, challengerId, tests, settings } = await twoFunnels();
    const as = (req: ReturnType<typeof post>) => req.set('Cookie', cookie);
    const exp = (await as(post(tests)).send(settings({ metric: 'paid' })).expect(201)).body;
    expect(exp.metric).toBe('paid');
    await as(post(`${tests}/${exp.id}/start`)).expect(200);
    const customer = await ctx.prisma.customer.create({ data: { provider: 'fake', providerRef: randomUUID(), email: 'c@example.com' } });
    // A buyer in a group: plan "weekly" is charged at once (699); "monthly" has a 7-day trial (1999 once active).
    const buy = async (variant: 'A' | 'B', planId: string, sub: 'trialing' | 'active' | 'canceled' | null, charged = sub === 'active') => {
      const visitorId = randomUUID();
      await ctx.prisma.assignment.create({ data: { experimentId: exp.id, visitorId, variant, assignedAt: new Date(Date.now() - 60_000) } });
      if (!planId) return;
      const checkout = await ctx.prisma.checkout.create({
        data: { id: randomUUID(), funnelId: variant === 'A' ? funnelId : challengerId, version: 1, planId, email: 'c@example.com', visitorId, provider: 'fake', providerRef: randomUUID(), url: 'https://x', status: 'completed' },
      });
      if (sub) {
        await ctx.prisma.subscription.create({
          data: { provider: 'fake', providerRef: randomUUID(), customerId: customer.id, checkoutId: checkout.id, planId, status: sub, currentPeriodEnd: new Date(), providerUpdatedAt: new Date(), firstChargedAt: charged ? new Date(Date.now() - 1000) : null },
        });
      }
    };
    await buy('A', 'weekly', 'active');
    await buy('A', 'monthly', 'trialing'); // subscribed, not paid yet
    await buy('A', '', null);
    await buy('B', 'monthly', 'active'); // trial turned active: paid 1999
    await buy('B', 'yearly', 'canceled', true); // paid once, canceled since: still paid
    await buy('B', '', null);

    const { results } = (await as(ctx.http().get(`${tests}/${exp.id}`)).expect(200)).body;
    expect(results.currency).toBe('USD');
    expect(results.variants.map((v: object) => v)).toEqual([
      expect.objectContaining({ key: 'A', visitors: 3, purchases: 2, trials: 1, paid: 1, revenue: 699, vsControl: null }),
      expect.objectContaining({ key: 'B', visitors: 3, purchases: 2, trials: 2, paid: 2, revenue: 1999 + 7999 }),
    ]);
    // On "paid": a rate, 1/3 vs 2/3.
    expect(results.variants[1].vsControl.diff).toBeCloseTo(1 / 3, 5);
    // The metric is fixed once the test has started (new groups begin a new run, where it may change).
    await as(post(`${tests}/${exp.id}/pause`)).expect(200);
    await as(ctx.http().patch(`${tests}/${exp.id}`).set('Origin', ORIGIN)).send(settings({ metric: 'revenue' })).expect(409);
  });

  it('ending: keep A stops the test; ship B sends everyone to B uncounted and guards the entry funnel', async () => {
    const { cookie, funnelId, challengerId, tests, settings } = await twoFunnels();
    const as = (req: ReturnType<typeof post>) => req.set('Cookie', cookie);
    const draft = (await as(post(tests)).send(settings()).expect(201)).body;
    await as(post(`${tests}/${draft.id}/end`)).send({ winner: 'A' }).expect(409); // never started: delete instead
    await as(post(`${tests}/${draft.id}/start`)).expect(200);
    const visitor = randomUUID();
    await assign(funnelId, visitor);

    // Keep A: no test any more.
    const kept = (await as(post(`${tests}/${draft.id}/end`)).send({ winner: 'A' }).expect(200)).body;
    expect(kept).toMatchObject({ status: 'ended', winner: null, participants: 1 });
    expect((await ctx.http().get(`/v1/public/experiments/running?funnelId=${funnelId}`).expect(200)).body).toEqual({ running: false });
    await as(ctx.http().patch(`${tests}/${draft.id}`).set('Origin', ORIGIN)).send(settings({ name: 'x' })).expect(409); // final

    // Ship B (the winner can be changed later): every visitor goes to B, nobody is stored.
    const shipped = (await as(post(`${tests}/${draft.id}/end`)).send({ winner: 'B' }).expect(200)).body;
    expect(shipped).toMatchObject({ status: 'ended', winner: 'B' });
    for (let i = 0; i < 5; i++) {
      const { experiment } = (await assign(funnelId, randomUUID())).body;
      expect(experiment).toMatchObject({ variant: 'B', next: { funnelId: challengerId } });
    }
    expect(await ctx.prisma.assignment.count({ where: { experimentId: draft.id } })).toBe(1);
    // A visitor without analytics consent is routed too (never counted); while a test runs, they stay out of it.
    expect((await assign(funnelId, randomUUID(), { participate: false })).body.experiment).toMatchObject({ variant: 'B' });
    // Results froze at the end: a purchase after it (an A participant buying in the winner's funnel) does not count.
    await ctx.prisma.checkout.create({
      data: { id: randomUUID(), funnelId: challengerId, version: 1, planId: 'x', email: 'a@example.com', visitorId: visitor, provider: 'fake', providerRef: randomUUID(), url: 'https://x', status: 'completed' },
    });
    const frozen = (await as(ctx.http().get(`${tests}/${draft.id}`)).expect(200)).body;
    expect(frozen.results.variants.map((v: { purchases: number }) => v.purchases)).toEqual([0, 0]);

    // While it ships, another test cannot take the entry funnel, and the funnels' first step is guarded.
    const second = (await as(post(tests)).send(settings({ name: 'Second' })).expect(201)).body;
    expect((await as(post(`${tests}/${second.id}/start`)).expect(409)).body.detail).toMatch(/sends this funnel's traffic/);
    // Stop shipping: back to the entry funnel, and the other test may start.
    await as(post(`${tests}/${draft.id}/end`)).send({ winner: 'A' }).expect(200);
    await as(post(`${tests}/${second.id}/start`)).expect(200);
  });

  it('a test row cached by another process (paused there, groups changed) admits nobody new', async () => {
    const { cookie, funnelId, tests, settings } = await twoFunnels();
    const exp = (await post(tests).set('Cookie', cookie).send(settings()).expect(201)).body;
    await post(`${tests}/${exp.id}/start`).set('Cookie', cookie).expect(200);
    await assign(funnelId, randomUUID()); // this process now caches the running row
    // Another process pauses it and changes the groups: this process's cache does not hear about it.
    await ctx.prisma.experiment.update({ where: { id: exp.id }, data: { status: 'paused' } });
    let joined = 0;
    for (let i = 0; i < 10; i++) if ((await assign(funnelId, randomUUID())).body.experiment) joined++;
    expect(joined).toBe(0);
    expect(await ctx.prisma.assignment.count({ where: { experimentId: exp.id } })).toBe(1);
  });

  it('results: assigned visitors and their confirmed purchases per group, compared with the control', async () => {
    const { cookie, funnelId, challengerId, tests, settings } = await twoFunnels();
    const exp = (await post(tests).set('Cookie', cookie).send(settings()).expect(201)).body;
    await post(`${tests}/${exp.id}/start`).set('Cookie', cookie).expect(200);
    const byGroup: Record<string, string[]> = { A: [], B: [] };
    while (byGroup['A']!.length < 3 || byGroup['B']!.length < 3) {
      const visitor = randomUUID();
      const { experiment } = (await assign(funnelId, visitor)).body;
      byGroup[experiment.variant]!.push(visitor);
    }
    await buy(funnelId, byGroup['A']![0]!); // A buys in the entry funnel
    await buy(challengerId, byGroup['B']![0]!); // B buys in the challenger
    await buy(challengerId, byGroup['B']![1]!);
    await buy(funnelId, randomUUID()); // not in the test: not counted

    const res = (await ctx.http().get(`${tests}/${exp.id}`).set('Cookie', cookie).expect(200)).body;
    const [a, b] = res.results.variants;
    expect(a).toMatchObject({ key: 'A', visitors: byGroup['A']!.length, purchases: 1, vsControl: null });
    expect(b).toMatchObject({ key: 'B', visitors: byGroup['B']!.length, purchases: 2 });
    expect(b.vsControl.pValue).toBeGreaterThan(0);
    expect(res.participants).toBe(byGroup['A']!.length + byGroup['B']!.length);
  });

  it('a paused test admits nobody new, but its participants keep their group', async () => {
    const { cookie, funnelId, tests, settings } = await twoFunnels();
    const exp = (await post(tests).set('Cookie', cookie).send(settings({ variants: [{ key: 'A', funnelId, weight: 1 }, { ...settings().variants[1]!, weight: 99 }] })).expect(201)).body;
    await post(`${tests}/${exp.id}/start`).set('Cookie', cookie).expect(200);
    let inB = randomUUID();
    while ((await assign(funnelId, inB)).body.experiment?.variant !== 'B') inB = randomUUID();
    await post(`${tests}/${exp.id}/pause`).set('Cookie', cookie).expect(200);

    // The entry funnel still asks (someone may be a participant), the participant goes on in B, a newcomer does not join.
    expect((await ctx.http().get(`/v1/public/experiments/running?funnelId=${funnelId}`).expect(200)).body).toEqual({ running: true });
    expect((await assign(funnelId, inB)).body.experiment).toMatchObject({ variant: 'B', next: { slug: 'quiz-b' } });
    expect((await assign(funnelId, randomUUID())).body).toEqual({ experiment: null });
    expect(await ctx.prisma.assignment.count()).toBe(1);
  });

  it('a funnel in an active test cannot publish a different first step', async () => {
    const { ws, cookie, challengerId, tests, settings } = await twoFunnels();
    const exp = (await post(tests).set('Cookie', cookie).send(settings()).expect(201)).body;
    await post(`${tests}/${exp.id}/start`).set('Cookie', cookie).expect(200);
    const base = `/v1/workspaces/${ws}/funnels/${challengerId}`;
    const detail = (await ctx.http().get(base).set('Cookie', cookie).expect(200)).body;
    const edit = async (change: (draft: any) => void) => {
      const current = (await ctx.http().get(base).set('Cookie', cookie).expect(200)).body;
      const draft = structuredClone(current.draft);
      change(draft);
      return (await ctx.http().patch(base).set('Origin', ORIGIN).set('Cookie', cookie).send({ draft, revision: current.revision }).expect(200)).body.revision as number;
    };
    // Other steps may change; the first step's wording too (ids and type stay): the question and the answer labels.
    let revision = await edit((d) => (d.steps[0].title = 'What brings you here?'));
    await post(`${base}/publish`).set('Cookie', cookie).send({ revision }).expect(201);
    revision = await edit((d) => (d.steps[0].options[0].label = 'Lose some weight'));
    await post(`${base}/publish`).set('Cookie', cookie).send({ revision }).expect(201);
    // Answer order is presentation too: the split keys on option ids, not positions.
    revision = await edit((d) => d.steps[0].options.reverse());
    await post(`${base}/publish`).set('Cookie', cookie).send({ revision }).expect(201);
    // Removing an answer changes what the split depends on (and what answer conditions may name): refused.
    revision = await edit((d) => {
      d.steps[0].options = d.steps[0].options.filter((o: { id: string }) => o.id !== 'feel-better');
      d.routes = d.routes.filter((r: { when?: { optionId: string } }) => r.when?.optionId !== 'feel-better');
    });
    expect((await post(`${base}/publish`).set('Cookie', cookie).send({ revision }).expect(409)).body.detail).toMatch(/Short vs long/);
    expect(detail.publishedVersion).toBe(1);
    // The editor gets the live first step's signature, to warn before such a publish instead of after.
    expect(detail.liveFirstStep).toBe(JSON.stringify(['goal', 'single', ['build-muscle', 'feel-better', 'lose-weight']]));
  });

  it('assignment allows as many requests per IP as events (visitors share NATs), and still has a limit', async () => {
    const dev = await createTestApp({ NODE_ENV: 'development' });
    try {
      const funnelId = randomUUID(); // no test: the cheapest answer, the limit is what is under test
      const assignOnce = () => dev.http().post('/v1/public/experiments/assign').set('Origin', ORIGIN).send({ funnelId, visitorId: randomUUID(), answer: [] });
      for (let i = 0; i < 6; i++) {
        const batch = await Promise.all(Array.from({ length: 50 }, assignOnce));
        expect(batch.every((r) => r.status === 200)).toBe(true);
      }
      expect((await assignOnce()).status).toBe(429);
    } finally {
      await dev.app.close();
    }
  });

  it('only owners of the workspace see and manage its tests', async () => {
    const { cookie, tests, settings } = await twoFunnels();
    const exp = (await post(tests).set('Cookie', cookie).send(settings()).expect(201)).body;
    const stranger = await signIn(ctx.http, 'stranger@example.com');
    await ctx.http().get(tests).set('Cookie', stranger).expect(404);
    await post(`${tests}/${exp.id}/start`).set('Cookie', stranger).expect(404);
    // Their own workspace cannot point a test at someone else's funnels.
    const strangerWs = (await ctx.http().get('/v1/me').set('Cookie', stranger)).body.workspaces[0].slug;
    await post(`/v1/workspaces/${strangerWs}/experiments`).set('Cookie', stranger).send(settings()).expect(400);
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
