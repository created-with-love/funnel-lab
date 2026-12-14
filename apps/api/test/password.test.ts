import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestApp, ORIGIN, resetDb } from './app';

const GOOGLE = { GOOGLE_CLIENT_ID: 'test-client.apps.googleusercontent.com', GOOGLE_CLIENT_SECRET: 'test-google-secret' };

let ctx: Awaited<ReturnType<typeof createTestApp>>;
beforeAll(async () => {
  ctx = await createTestApp(GOOGLE);
});
afterAll(async () => {
  await ctx.app.close();
});
beforeEach(async () => {
  await resetDb(ctx.prisma, ctx.redis);
});
afterEach(() => {
  vi.restoreAllMocks();
});

const post = (path: string, body: object) => ctx.http().post(path).set('Origin', ORIGIN).send(body);
const cookieOf = (res: { headers: Record<string, unknown> }) =>
  ([] as string[]).concat(res.headers['set-cookie'] as string[]).find((c) => c.startsWith('fl_session='))!.split(';')[0]!;
const me = (cookie: string) => ctx.http().get('/v1/me').set('Cookie', cookie);

describe('email and password accounts', () => {
  it('registering signs in at once, into a kept workspace with the sample funnels and A/B tests', async () => {
    const res = await post('/v1/auth/register', { email: 'Ann@Example.com', password: 'correct horse' }).expect(204);
    const { body } = await me(cookieOf(res)).expect(200);
    expect(body.email).toBe('ann@example.com');
    expect(body.workspaces).toEqual([expect.objectContaining({ name: "ann's workspace", role: 'owner', readOnly: false, expiresAt: null })]);
    const ws = body.workspaces[0].slug;
    const funnels = (await ctx.http().get(`/v1/workspaces/${ws}/funnels`).set('Cookie', cookieOf(res)).expect(200)).body;
    expect(funnels).toHaveLength(3);
    const tests = (await ctx.http().get(`/v1/workspaces/${ws}/experiments`).set('Cookie', cookieOf(res)).expect(200)).body;
    expect(tests).toHaveLength(2);
    expect((await ctx.prisma.user.findUniqueOrThrow({ where: { email: 'ann@example.com' } })).passwordHash).toMatch(/^scrypt\$32768\$8\$1\$/);
  });

  it('one account per address, and a short password is refused before anything is stored', async () => {
    await post('/v1/auth/register', { email: 'ann@example.com', password: 'correct horse' }).expect(204);
    const again = await post('/v1/auth/register', { email: 'ANN@example.com', password: 'another one' }).expect(409);
    expect(again.body.detail).toMatch(/already exists/);
    await post('/v1/auth/register', { email: 'bob@example.com', password: 'short' }).expect(422);
    await post('/v1/auth/register', { email: 'x@sandbox.funnel-lab.dev', password: 'correct horse' }).expect(400);
    expect(await ctx.prisma.user.count()).toBe(1);
  });

  it('signs in with the right password only, with one message for every failure', async () => {
    await post('/v1/auth/register', { email: 'ann@example.com', password: 'correct horse' }).expect(204);
    const wrong = await post('/v1/auth/login', { email: 'ann@example.com', password: 'wrong horse' }).expect(401);
    const unknown = await post('/v1/auth/login', { email: 'nobody@example.com', password: 'correct horse' }).expect(401);
    expect(wrong.body.detail).toBe('Wrong email or password');
    expect(unknown.body.detail).toBe(wrong.body.detail);
    const ok = await post('/v1/auth/login', { email: 'Ann@example.com', password: 'correct horse' }).expect(204);
    expect((await me(cookieOf(ok)).expect(200)).body.email).toBe('ann@example.com');
  });

  it('pauses guessing one account after 10 attempts, even with the right password', async () => {
    await post('/v1/auth/register', { email: 'ann@example.com', password: 'correct horse' }).expect(204);
    for (let i = 0; i < 10; i++) await post('/v1/auth/login', { email: 'ann@example.com', password: `guess ${i}` }).expect(401);
    const res = await post('/v1/auth/login', { email: 'ann@example.com', password: 'correct horse' }).expect(429);
    expect(res.body.detail).toMatch(/Try again in 15 minutes/);
  });

  it('successful sign-ins do not count towards the pause, and one network makes at most 5 accounts a day', async () => {
    await post('/v1/auth/register', { email: 'ann@example.com', password: 'correct horse' }).expect(204);
    for (let i = 0; i < 12; i++) {
      if (i % 3 === 0) await post('/v1/auth/login', { email: 'ann@example.com', password: 'typo' }).expect(401);
      await post('/v1/auth/login', { email: 'ann@example.com', password: 'correct horse' }).expect(204);
    }
    for (let i = 2; i <= 5; i++) await post('/v1/auth/register', { email: `u${i}@example.com`, password: 'correct horse' }).expect(204);
    const res = await post('/v1/auth/register', { email: 'u6@example.com', password: 'correct horse' }).expect(429);
    expect(res.body.detail).toMatch(/Try again tomorrow/);
  });

  it('the address owner signing in with Google takes over an unconfirmed password account: the password and its sessions stop working', async () => {
    const squatter = cookieOf(await post('/v1/auth/register', { email: 'ann@example.com', password: 'squatter pw' }).expect(204));
    const part = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const idToken = `${part({})}.${part({ iss: 'https://accounts.google.com', aud: GOOGLE.GOOGLE_CLIENT_ID, exp: Date.now() / 1000 + 600, email_verified: true, email: 'ann@example.com' })}.sig`;
    const realFetch = globalThis.fetch;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) =>
      String(input) === 'https://oauth2.googleapis.com/token' ? Response.json({ id_token: idToken }) : realFetch(input, init),
    );
    const start = await post('/v1/auth/google', {}).expect(200);
    const state = new URL(start.body.url).searchParams.get('state');
    const oauth = (start.headers['set-cookie'] as unknown as string[])[0]!.split(';')[0]!;
    const back = await ctx.http().get(`/v1/auth/google/callback?code=c&state=${state}`).set('Cookie', oauth).expect(302);

    expect((await me(cookieOf(back)).expect(200)).body.email).toBe('ann@example.com');
    await me(squatter).expect(401);
    await post('/v1/auth/login', { email: 'ann@example.com', password: 'squatter pw' }).expect(401);
    expect(await ctx.prisma.user.count()).toBe(1);
  });
});
