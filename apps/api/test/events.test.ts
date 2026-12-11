import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { FunnelEvent } from '@funnel-lab/contracts';
import { WebRevalidator } from '../src/worker/web-revalidator';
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

const post = (path: string, cookie?: string) => {
  const req = ctx.http().post(path).set('Origin', ORIGIN);
  return cookie ? req.set('Cookie', cookie) : req;
};

/** A funnel with v1 published, then a renamed first step published as v2. */
async function twoVersions() {
  const cookie = await signIn(ctx.http, 'ann@example.com');
  const ws = (await ctx.http().get('/v1/me').set('Cookie', cookie)).body.workspaces[0].slug as string;
  const created = await post(`/v1/workspaces/${ws}/funnels`, cookie).send({ name: 'Quiz', slug: 'quiz' }).expect(201);
  const id = created.body.id as string;
  const url = `/v1/workspaces/${ws}/funnels/${id}`;
  await post(`${url}/publish`, cookie).send({ revision: 0 }).expect(201);
  const draft = structuredClone(created.body.draft);
  draft.steps[0].title = 'Version two';
  await ctx.http().patch(url).set('Origin', ORIGIN).set('Cookie', cookie).send({ draft, revision: 0 }).expect(200);
  await post(`${url}/publish`, cookie).send({ revision: 1 }).expect(201);
  return { cookie, ws, id, url };
}

const event = (funnelId: string, overrides: Partial<FunnelEvent> = {}): FunnelEvent => ({
  id: randomUUID(),
  visitorId: randomUUID(),
  funnelId,
  version: 1,
  name: 'step_view',
  stepId: 'goal',
  occurredAt: new Date().toISOString(),
  ...overrides,
});

describe('pinned versions', () => {
  it('serves any published version forever, and only published ones', async () => {
    const { ws } = await twoVersions();
    const v1 = await ctx.http().get(`/v1/public/funnels/${ws}/quiz/versions/1`).expect(200);
    expect(v1.body.version).toBe(1);
    expect(v1.body.config.steps[0].title).not.toBe('Version two');
    expect(v1.headers['cache-control']).toBe('public, max-age=31536000, immutable');

    expect((await ctx.http().get(`/v1/public/funnels/${ws}/quiz`).expect(200)).body.version).toBe(2);
    await ctx.http().get(`/v1/public/funnels/${ws}/quiz/versions/3`).expect(404);
    await ctx.http().get(`/v1/public/funnels/${ws}/quiz/versions/0`).expect(404);
    await ctx.http().get(`/v1/public/funnels/${ws}/quiz/versions/abc`).expect(400);
  });

  it('a version asked for before it existed is served as soon as it is published', async () => {
    const { ws, cookie, url } = await twoVersions();
    await ctx.http().get(`/v1/public/funnels/${ws}/quiz/versions/3`).expect(404); // "not found" is now cached
    const { body } = await ctx.http().get(url).set('Cookie', cookie).expect(200);
    await ctx.http().patch(url).set('Origin', ORIGIN).set('Cookie', cookie).send({ draft: { ...body.draft, name: 'v3' }, revision: body.revision }).expect(200);
    await post(`${url}/publish`, cookie).send({ revision: body.revision + 1 }).expect(201);
    expect((await ctx.http().get(`/v1/public/funnels/${ws}/quiz/versions/3`).expect(200)).body.version).toBe(3);
  });
});

describe('event ingestion', () => {
  it('stores a batch once, even when it is sent twice', async () => {
    const { id } = await twoVersions();
    const batch = { events: [event(id), event(id, { name: 'step_complete', props: { answer: 'lose-weight' } })] };
    expect((await post('/v1/public/events').send(batch).expect(202)).body).toEqual({ accepted: 2, rejected: 0 });
    await post('/v1/public/events').send(batch).expect(202);
    expect(await ctx.prisma.event.count()).toBe(2);
  });

  it('drops events for unknown funnels, versions and steps, and from broken clocks', async () => {
    const { id } = await twoVersions();
    const batch = {
      events: [
        event(id),
        event(randomUUID()),
        event(id, { version: 9 }),
        event(id, { stepId: 'nope' }),
        event(id, { occurredAt: new Date(Date.now() + 3600_000).toISOString() }),
      ],
    };
    expect((await post('/v1/public/events').send(batch).expect(202)).body).toEqual({ accepted: 1, rejected: 4 });
  });

  it('drops invalid events one by one, never stores an email, and rejects requests from other sites', async () => {
    const { id } = await twoVersions();
    await post('/v1/public/events').send({ events: Array.from({ length: 51 }, () => event(id)) }).expect(422);
    await post('/v1/public/events').send({ events: 'nope' }).expect(422);
    const batch = {
      events: [
        event(id),
        { ...event(id), props: { utm_source: 'reader@example.com' } }, // email in a valid key: dropped
        { ...event(id), props: { 'bad key': 'x' } },
        { ...event(id), props: { answer: 'a\u0000b' } },
        { nonsense: true },
      ],
    };
    expect((await post('/v1/public/events').send(batch).expect(202)).body).toEqual({ accepted: 1, rejected: 4 });
    const withEmail = await ctx.prisma.$queryRaw<{ n: number }[]>`SELECT COUNT(*)::int AS n FROM "Event" WHERE props::text LIKE '%@%'`;
    expect(withEmail[0]!.n).toBe(0);
    await ctx.http().post('/v1/public/events').set('Origin', 'https://evil.example').send({ events: [event(id)] }).expect(403);
  });
});

describe('funnel stats', () => {
  it('counts unique visitors per step across versions, in the order of the live version', async () => {
    const { cookie, id, url } = await twoVersions();
    const ann = randomUUID();
    const bob = randomUUID();
    await post('/v1/public/events').send({
      events: [
        event(id, { version: 2, visitorId: ann }),
        event(id, { version: 2, visitorId: ann }), // same visitor twice: still one
        event(id, { version: 2, visitorId: ann, name: 'step_complete' }),
        event(id, { version: 2, visitorId: bob }),
        event(id, { version: 2, visitorId: ann, name: 'checkout_start', stepId: 'paywall' }),
        event(id, { version: 1, visitorId: randomUUID() }), // still finishing v1: counted, a publish does not reset stats
      ],
    }).expect(202);

    const stats = await ctx.http().get(`${url}/stats`).set('Cookie', cookie).expect(200);
    expect(stats.body).toMatchObject({ days: 7, version: 2, visitors: 3, checkoutStarts: 1 });
    expect(stats.body.steps[0]).toEqual({ stepId: 'goal', views: 3, completes: 1 });
    expect(stats.body.steps.at(-1).stepId).toBe('paywall');

    const bobCookie = await signIn(ctx.http, 'bob@example.com');
    await ctx.http().get(`${url}/stats`).set('Cookie', bobCookie).expect(404);
  });
});

describe('web revalidation', () => {
  it('asks the web app to re-render the entry page, with the shared secret', async () => {
    const calls: { auth?: string; body: string }[] = [];
    const server = createServer((req: IncomingMessage, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        calls.push({ auth: req.headers.authorization, body });
        res.writeHead(calls.length === 1 ? 500 : 204).end();
      });
    });
    await new Promise<void>((r) => server.listen(0, r));
    const port = (server.address() as AddressInfo).port;
    try {
      const secret = 's'.repeat(32);
      const web = new WebRevalidator(testEnv({ APP_URL: `http://localhost:${port}`, REVALIDATE_SECRET: secret }));
      await expect(web.revalidate('funnel:ws:quiz')).rejects.toThrow('HTTP 500'); // BullMQ will retry
      await web.revalidate('funnel:ws:quiz');
      expect(calls[1]).toEqual({ auth: `Bearer ${secret}`, body: JSON.stringify({ tag: 'funnel:ws:quiz' }) });

      await new WebRevalidator(testEnv()).revalidate('funnel:ws:quiz'); // no secret: no call
      expect(calls).toHaveLength(2);
    } finally {
      server.close();
    }
  });
});
