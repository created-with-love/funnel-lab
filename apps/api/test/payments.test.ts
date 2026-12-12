import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { FakeProviderService, fakeSignature } from '../src/payments/fake/fake-provider.service';
import { WebhookProcessor } from '../src/payments/webhook-processor';
import { createTestApp, OPS_TOKEN, ORIGIN, resetDb, signIn, testEnv } from './app';

let ctx: Awaited<ReturnType<typeof createTestApp>>;
const SECRET = testEnv().FAKE_PROVIDER_SECRET;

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
const ops = (req: ReturnType<typeof post>) => req.set('Authorization', `Bearer ${OPS_TOKEN}`);

/** A published funnel from the default template (plans: weekly without trial, monthly and yearly with 7 days). */
async function publishedFunnel() {
  const cookie = await signIn(ctx.http, 'owner@example.com');
  const ws = (await ctx.http().get('/v1/me').set('Cookie', cookie)).body.workspaces[0].slug as string;
  const created = await post(`/v1/workspaces/${ws}/funnels`).set('Cookie', cookie).send({ name: 'Quiz', slug: 'quiz' }).expect(201);
  await post(`/v1/workspaces/${ws}/funnels/${created.body.id}/publish`).set('Cookie', cookie).send({ revision: 0 }).expect(201);
  return { ws, cookie, funnelId: created.body.id as string, statsUrl: `/v1/workspaces/${ws}/funnels/${created.body.id}/stats` };
}

const checkoutBody = (funnelId: string, planId = 'monthly') => ({ funnelId, version: 1, planId, email: 'buyer@example.com' });

function checkout(funnelId: string, key = randomUUID(), body: object = checkoutBody(funnelId)) {
  return post('/v1/public/checkout').set('Idempotency-Key', key).send(body);
}

/** Signs like FakeProvider does: HMAC-SHA256 over "timestamp:body". */
function sendWebhook(event: object, { timestamp = Math.floor(Date.now() / 1000), secret = SECRET, provider = 'fake' } = {}) {
  const body = JSON.stringify(event);
  return ctx
    .http()
    .post(`/v1/webhooks/${provider}`)
    .set('Content-Type', 'application/json')
    .set('Fake-Signature', `ts=${timestamp};h1=${fakeSignature(secret, timestamp, body)}`)
    .send(body);
}

/** Webhooks the fake provider wrote to the outbox for delivery (no relay or worker runs in these tests), oldest first. */
const pendingDeliveries = { name: 'fake-provider.deliver', dispatchedAt: null };
async function queuedWebhooks() {
  const rows = await ctx.prisma.outboxMessage.findMany({ where: pendingDeliveries, orderBy: { createdAt: 'asc' } });
  return rows.map((r) => (r.payload as { event: Record<string, any> }).event);
}
async function drainQueuedWebhooks() {
  const events = await queuedWebhooks();
  await ctx.prisma.outboxMessage.updateMany({ where: pendingDeliveries, data: { dispatchedAt: new Date() } });
  return events;
}

/** What the worker does with every stored webhook. */
async function processInbox() {
  const rows = await ctx.prisma.webhookInbox.findMany({ where: { status: 'received' }, orderBy: { receivedAt: 'asc' } });
  for (const row of rows) await ctx.app.get(WebhookProcessor).process(row.id, { attempt: 1, final: false }).catch(() => undefined);
  return ctx.prisma.webhookInbox.findMany({ orderBy: { receivedAt: 'asc' } });
}

/** Visitor buys a plan: checkout → test card → webhook delivered and processed. */
async function buy(funnelId: string, planId = 'monthly') {
  const { body } = await checkout(funnelId, randomUUID(), checkoutBody(funnelId, planId)).expect(201);
  const sessionId = (body.url as string).split('/').pop()!;
  await post(`/v1/fake-provider/sessions/${sessionId}/complete`).send({ outcome: 'paid' }).expect(200);
  for (const event of await drainQueuedWebhooks()) await sendWebhook(event).expect(200);
  await processInbox();
  const sub = await ctx.prisma.fakeProviderSubscription.findFirstOrThrow({ where: { sessionId } });
  return { checkoutId: body.checkoutId as string, sessionId, subId: sub.id };
}

/** The provider changes the subscription on its own (renewal, failed card…) and queues the webhook. */
async function providerDoes(subId: string, action: string) {
  await ops(post(`/v1/fake-provider/subscriptions/${subId}/${action}`)).expect(200);
  const [event] = await drainQueuedWebhooks();
  return event!;
}

describe('checkout', () => {
  it('takes the price from the published version and sends the visitor to the provider', async () => {
    const { funnelId } = await publishedFunnel();
    const { body } = await checkout(funnelId).expect(201);
    expect(body.url).toMatch(new RegExp(`^${ORIGIN}/pay/fake/fps_[0-9a-f]{24}$`));
    const session = await ctx.http().get(`/v1/fake-provider/sessions/${body.url.split('/').pop()}`).expect(200);
    expect(session.body).toMatchObject({ planTitle: '1 month', amountCents: 1999, currency: 'USD', trialDays: 7, status: 'open' });
    expect(session.body.cancelUrl).toMatch(/\/quiz\/v\/1\/paywall$/);

    const state = await ctx.http().get(`/v1/public/checkouts/${body.checkoutId}`).expect(200);
    expect(state.body).toEqual({ status: 'open', planId: 'monthly', subscription: null });
  });

  it('is idempotent: the same key returns the same checkout, a different body with it is refused', async () => {
    const { funnelId } = await publishedFunnel();
    const key = randomUUID();
    const first = await checkout(funnelId, key).expect(201);
    const again = await checkout(funnelId, key).expect(201);
    expect(again.body).toEqual(first.body);
    await checkout(funnelId, key, checkoutBody(funnelId, 'yearly')).expect(422);
    expect(await ctx.prisma.checkout.count()).toBe(1);
    expect(await ctx.prisma.fakeProviderSession.count()).toBe(1);
  });

  it('a double click creates one checkout', async () => {
    const { funnelId } = await publishedFunnel();
    const key = randomUUID();
    const results = await Promise.all(Array.from({ length: 5 }, () => checkout(funnelId, key)));
    expect(results.every((r) => r.status === 201 || r.status === 409)).toBe(true);
    expect(await ctx.prisma.fakeProviderSession.count()).toBe(1);
    // Every success is the same checkout, and a retry after the 409s gets it too.
    const ids = new Set(results.filter((r) => r.status === 201).map((r) => r.body.checkoutId));
    expect(ids.size).toBe(1);
    expect((await checkout(funnelId, key).expect(201)).body.checkoutId).toBe([...ids][0]);
  });

  it('refuses unknown plans and versions, a missing key and other sites', async () => {
    const { funnelId } = await publishedFunnel();
    await checkout(funnelId, randomUUID(), checkoutBody(funnelId, 'lifetime')).expect(422);
    await checkout(funnelId, randomUUID(), { ...checkoutBody(funnelId), version: 2 }).expect(404);
    await post('/v1/public/checkout').send(checkoutBody(funnelId)).expect(400);
    await ctx.http().post('/v1/public/checkout').set('Origin', 'https://evil.example').set('Idempotency-Key', randomUUID()).send(checkoutBody(funnelId)).expect(403);
    // A failed attempt releases its key: the visitor can fix the input and retry with the same one.
    expect(await ctx.prisma.idempotencyKey.count()).toBe(0);
  });
});

describe('payment → webhook → access', () => {
  it('grants access only after the provider confirms, and counts the purchase', async () => {
    const { funnelId, cookie, statsUrl } = await publishedFunnel();
    const { body } = await checkout(funnelId).expect(201);
    const sessionId = body.url.split('/').pop();
    const done = await post(`/v1/fake-provider/sessions/${sessionId}/complete`).send({ outcome: 'paid' }).expect(200);
    expect(done.body.redirectUrl).toBe(`${ORIGIN}/${(await ctx.prisma.workspace.findFirstOrThrow()).slug}/quiz/thanks?checkout=${body.checkoutId}`);

    // The browser is back, but nothing is confirmed until the webhook arrives.
    expect((await ctx.http().get(`/v1/public/checkouts/${body.checkoutId}`)).body.status).toBe('open');

    const [event] = await drainQueuedWebhooks();
    expect(event).toMatchObject({ event_type: 'subscription.created', data: { status: 'trialing', custom_data: { checkout_id: body.checkoutId } } });
    expect((await sendWebhook(event!).expect(200)).body).toEqual({ received: true, duplicate: false });
    // Stored and queued in one transaction.
    expect(await ctx.prisma.outboxMessage.count({ where: { name: 'webhook.process' } })).toBe(1);

    const inbox = await processInbox();
    expect(inbox).toMatchObject([{ status: 'processed', note: 'Created as trialing', attempts: 1 }]);
    const state = await ctx.http().get(`/v1/public/checkouts/${body.checkoutId}`).expect(200);
    expect(state.body).toMatchObject({ status: 'completed', subscription: { status: 'trialing', access: true } });

    const stats = await ctx.http().get(statsUrl).set('Cookie', cookie).expect(200);
    expect(stats.body.purchases).toBe(1);
  });

  it('a declined card sends the visitor back to the paywall and creates nothing', async () => {
    const { funnelId } = await publishedFunnel();
    const { body } = await checkout(funnelId).expect(201);
    const sessionId = body.url.split('/').pop();
    const res = await post(`/v1/fake-provider/sessions/${sessionId}/complete`).send({ outcome: 'declined' }).expect(200);
    expect(res.body.redirectUrl).toMatch(/\/quiz\/v\/1\/paywall\?payment=declined$/);
    // Pressing "pay" afterwards (back button) does not turn a declined session into a payment.
    await post(`/v1/fake-provider/sessions/${sessionId}/complete`).send({ outcome: 'paid' }).expect(200);
    expect(await queuedWebhooks()).toEqual([]);
    expect(await ctx.prisma.fakeProviderSubscription.count()).toBe(0);
  });

  it('a duplicate delivery is stored once and applied once', async () => {
    const { funnelId } = await publishedFunnel();
    await checkout(funnelId).expect(201).then(async ({ body }) => {
      await post(`/v1/fake-provider/sessions/${body.url.split('/').pop()}/complete`).send({ outcome: 'paid' }).expect(200);
    });
    const [event] = await drainQueuedWebhooks();
    const answers = await Promise.all([sendWebhook(event!), sendWebhook(event!), sendWebhook(event!)]);
    expect(answers.map((a) => a.status)).toEqual([200, 200, 200]);
    expect(answers.filter((a) => a.body.duplicate === false)).toHaveLength(1);
    expect(await ctx.prisma.webhookInbox.count()).toBe(1);
    expect(await ctx.prisma.outboxMessage.count({ where: { name: 'webhook.process' } })).toBe(1);
  });
});

describe('subscription lifecycle', () => {
  it('follows the provider: trial → active → past due (keeps access) → recovered → canceled (until period end)', async () => {
    const { funnelId } = await publishedFunnel();
    const { checkoutId, subId } = await buy(funnelId);
    const state = async () => (await ctx.http().get(`/v1/public/checkouts/${checkoutId}`)).body.subscription;

    for (const [action, status] of [['renew', 'active'], ['payment_failed', 'past_due'], ['recover', 'active'], ['cancel', 'canceled']] as const) {
      await sendWebhook(await providerDoes(subId, action)).expect(200);
      await processInbox();
      expect(await state()).toMatchObject({ status, access: true });
    }
    // The first charge (trial → active) is kept through the later lapse and cancel: A/B results count it as paid.
    const sub = await ctx.prisma.subscription.findFirstOrThrow({ where: { providerRef: subId } });
    expect(sub.firstChargedAt).not.toBeNull();
    expect(sub.firstChargedAt!.getTime()).toBeLessThan(sub.providerUpdatedAt.getTime());
  });

  it('ignores events that arrive late: an older state never overwrites a newer one', async () => {
    const { funnelId } = await publishedFunnel();
    const { body } = await checkout(funnelId).expect(201);
    await post(`/v1/fake-provider/sessions/${body.url.split('/').pop()}/complete`).send({ outcome: 'paid' }).expect(200);
    const [created] = await drainQueuedWebhooks();
    const subId = created!.data.id;
    const renewed = await providerDoes(subId, 'renew');
    const failed = await providerDoes(subId, 'payment_failed');

    // Delivered newest first: past_due, then active, then the original "created" (with an older email on it).
    const outcomes = [];
    for (const event of [failed, renewed, { ...created!, data: { ...created!['data'], customer_email: 'old@example.com' } }]) {
      await sendWebhook(event).expect(200);
      outcomes.push((await processInbox()).at(-1)!);
    }
    expect(outcomes.map((r) => r.status)).toEqual(['processed', 'ignored', 'ignored']);
    expect(outcomes[1]!.note).toMatch(/^Stale/);
    expect((await ctx.prisma.customer.findFirstOrThrow()).email).toBe('buyer@example.com'); // a stale event changes nothing
    const sub = await ctx.prisma.subscription.findFirstOrThrow();
    expect(sub.status).toBe('past_due');
    expect(await ctx.prisma.checkout.findFirstOrThrow()).toMatchObject({ status: 'completed' });
  });

  it('refuses an impossible transition, and asks the provider when an event contradicts our state', async () => {
    const { funnelId } = await publishedFunnel();
    const { subId } = await buy(funnelId, 'weekly'); // no trial: starts active
    const later = (event: Record<string, any>, status: string) => ({
      ...event,
      event_id: `evt_${randomUUID()}`,
      data: { ...event['data'], status, updated_at: new Date(Date.now() + 60_000).toISOString() },
    });

    // active → trialing is impossible. The provider meanwhile moved to past_due (that webhook is still on its way):
    // the worker asks, and applies the provider's real state instead of the nonsense.
    const failed = await providerDoes(subId, 'payment_failed');
    await sendWebhook(later(failed, 'trialing')).expect(200);
    let inbox = await processInbox();
    expect(inbox.at(-1)).toMatchObject({ status: 'processed', note: 'active → past_due' });

    // canceled is terminal: a (forged or buggy) "active" after it is not applied.
    await sendWebhook(await providerDoes(subId, 'cancel')).expect(200);
    await processInbox();
    await sendWebhook(later(failed, 'active')).expect(200);
    inbox = await processInbox();
    expect(inbox.at(-1)).toMatchObject({ status: 'ignored', note: 'Invalid transition canceled → active' });
    expect((await ctx.prisma.subscription.findFirstOrThrow()).status).toBe('canceled');
  });
});

describe('webhook security and operations', () => {
  it('two first events for a new subscription at the same moment: one waits for a retry, the newest state wins', async () => {
    const { funnelId } = await publishedFunnel();
    const { body } = await checkout(funnelId).expect(201);
    await post(`/v1/fake-provider/sessions/${body.url.split('/').pop()}/complete`).send({ outcome: 'paid' }).expect(200);
    const [created] = await drainQueuedWebhooks();
    const renewed = await providerDoes(created!['data'].id, 'renew');
    await sendWebhook(created!).expect(200);
    await sendWebhook(renewed).expect(200);
    const rows = await ctx.prisma.webhookInbox.findMany();
    const processor = ctx.app.get(WebhookProcessor);
    const first = await Promise.allSettled(rows.map((r) => processor.process(r.id, { attempt: 1, final: false })));
    // What BullMQ does with a failed attempt: run it again.
    for (const [i, result] of first.entries()) {
      if (result.status === 'rejected') await processor.process(rows[i]!.id, { attempt: 2, final: false });
    }
    expect(await ctx.prisma.subscription.count()).toBe(1);
    expect((await ctx.prisma.subscription.findFirstOrThrow()).status).toBe('active');
    expect(await ctx.prisma.webhookInbox.count({ where: { status: 'received' } })).toBe(0);
  });

  it('rejects unsigned, forged, replayed-later and unknown-provider webhooks without storing them', async () => {
    const event = { event_id: 'evt_1', event_type: 'subscription.created', data: {} };
    await ctx.http().post('/v1/webhooks/fake').set('Content-Type', 'application/json').send(event).expect(401);
    await sendWebhook(event, { secret: 'not-the-secret-not-the-secret' }).expect(401);
    await sendWebhook(event, { timestamp: Math.floor(Date.now() / 1000) - 600 }).expect(401);
    await sendWebhook(event, { provider: 'paddle' }).expect(404);
    // Correctly signed, but not an event: refused as malformed (400), not as unauthenticated.
    await sendWebhook({ hello: 'world' }).expect(400);
    expect(await ctx.prisma.webhookInbox.count()).toBe(0);
  });

  it('a payload that cannot be understood is dead at once; operators see it and can replay it', async () => {
    await sendWebhook({ event_id: 'evt_broken', event_type: 'subscription.updated', data: { id: 'fsub_x' } }).expect(200);
    await sendWebhook({ event_id: 'evt_other', event_type: 'transaction.completed', data: {} }).expect(200);
    const inbox = await processInbox();
    expect(inbox.map((r) => [r.eventId, r.status])).toEqual([['evt_broken', 'dead'], ['evt_other', 'ignored']]);
    expect(inbox[0]!.note).toMatch(/^Cannot parse payload/);

    await ctx.http().get('/v1/ops/webhooks').expect(401);
    const dead = await ctx.http().get('/v1/ops/webhooks').set('Authorization', `Bearer ${OPS_TOKEN}`).expect(200);
    expect(dead.body.map((r: { eventId: string }) => r.eventId)).toEqual(['evt_broken']);
    const status = await ctx.http().get('/v1/ops/queues').set('Authorization', `Bearer ${OPS_TOKEN}`).expect(200);
    expect(status.body.webhooks).toEqual({ received: 0, dead: 1 });

    await ops(ctx.http().post(`/v1/ops/webhooks/${inbox[0]!.id}/replay`) as never).expect(202);
    expect(await ctx.prisma.webhookInbox.findUniqueOrThrow({ where: { id: inbox[0]!.id } })).toMatchObject({ status: 'received', attempts: 0 });
    expect(await ctx.prisma.outboxMessage.count({ where: { name: 'webhook.process' } })).toBe(3);
  });

  it('a failure is retried, and the last failed attempt marks the webhook dead', async () => {
    const { funnelId } = await publishedFunnel();
    const { body } = await checkout(funnelId).expect(201);
    await post(`/v1/fake-provider/sessions/${body.url.split('/').pop()}/complete`).send({ outcome: 'paid' }).expect(200);
    const [event] = await drainQueuedWebhooks();
    await sendWebhook(event!).expect(200);
    const row = await ctx.prisma.webhookInbox.findFirstOrThrow();

    // Simulate a database that refuses the write (a lock timeout, a full disk…).
    await ctx.prisma.$executeRawUnsafe(`CREATE FUNCTION fail_sub() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'disk full'; END $$`);
    await ctx.prisma.$executeRawUnsafe(`CREATE TRIGGER fail_sub BEFORE INSERT ON "Subscription" FOR EACH ROW EXECUTE FUNCTION fail_sub()`);
    try {
      const processor = ctx.app.get(WebhookProcessor);
      await expect(processor.process(row.id, { attempt: 1, final: false })).rejects.toThrow(/disk full/);
      expect(await ctx.prisma.webhookInbox.findUniqueOrThrow({ where: { id: row.id } })).toMatchObject({ status: 'received', attempts: 1 });
      await expect(processor.process(row.id, { attempt: 8, final: true })).rejects.toThrow(/disk full/);
      expect(await ctx.prisma.webhookInbox.findUniqueOrThrow({ where: { id: row.id } })).toMatchObject({ status: 'dead', attempts: 8 });
    } finally {
      await ctx.prisma.$executeRawUnsafe('DROP TRIGGER fail_sub ON "Subscription"');
      await ctx.prisma.$executeRawUnsafe('DROP FUNCTION fail_sub()');
    }
    // After the fix, a replay finishes the job.
    await ops(ctx.http().post(`/v1/ops/webhooks/${row.id}/replay`) as never).expect(202);
    expect((await processInbox())[0]).toMatchObject({ status: 'processed' });
  });

  it('a stored webhook whose job was lost is re-queued by the sweeper and by a replay', async () => {
    await sendWebhook({ event_id: 'evt_lost', event_type: 'transaction.completed', data: {} }).expect(200);
    const row = await ctx.prisma.webhookInbox.findFirstOrThrow();
    const processor = ctx.app.get(WebhookProcessor);
    expect(await processor.sweep()).toBe(0); // fresh rows are left to the relay
    await ctx.prisma.webhookInbox.update({ where: { id: row.id }, data: { receivedAt: new Date(Date.now() - 11 * 60_000) } });
    expect(await processor.sweep()).toBe(1);

    // Replay works on a "received" row too (before, it answered 202 and queued nothing).
    await ops(ctx.http().post(`/v1/ops/webhooks/${row.id}/replay`) as never).expect(202);
    expect(await ctx.prisma.outboxMessage.count({ where: { name: 'webhook.process' } })).toBe(2);
    await ops(ctx.http().post(`/v1/ops/webhooks/${randomUUID()}/replay`) as never).expect(404);
  });
});

it('FakeProvider payloads carry the checkout id through, like Paddle custom_data', () => {
  const payload = FakeProviderService.payload('subscription.created', {
    id: 'fsub_1', customerId: 'fcus_1', email: 'a@b.co', sessionId: 'fps_1', planId: 'monthly', interval: 'month',
    status: 'active', currentPeriodEnd: new Date(), metadata: { checkout_id: 'x' }, updatedAt: new Date(),
  });
  expect(payload.data.custom_data).toEqual({ checkout_id: 'x' });
});
