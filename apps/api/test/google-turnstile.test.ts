import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestApp, ORIGIN, resetDb } from './app';

const GOOGLE = { GOOGLE_CLIENT_ID: 'test-client.apps.googleusercontent.com', GOOGLE_CLIENT_SECRET: 'test-google-secret' };
const TURNSTILE = { TURNSTILE_SITE_KEY: '1x00000000000000000000AA', TURNSTILE_SECRET_KEY: '1x0000000000000000000000000000000AA' };

const realFetch = globalThis.fetch;
/** Stands in for Google's token endpoint and Cloudflare's siteverify; anything else goes out as usual. */
function fakeRemote(handlers: { token?: (body: URLSearchParams) => unknown; siteverify?: (body: URLSearchParams) => unknown }) {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    const body = new URLSearchParams(String(init?.body ?? ''));
    if (url === 'https://oauth2.googleapis.com/token' && handlers.token) return Response.json(handlers.token(body));
    if (url.includes('/turnstile/v0/siteverify') && handlers.siteverify) return Response.json(handlers.siteverify(body));
    return realFetch(input, init);
  });
}

function idToken(claims: Record<string, unknown>) {
  const part = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
  return `${part({ alg: 'RS256' })}.${part({ iss: 'https://accounts.google.com', aud: GOOGLE.GOOGLE_CLIENT_ID, exp: Date.now() / 1000 + 600, email_verified: true, ...claims })}.sig`;
}

describe('Google sign-in', () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  beforeAll(async () => {
    ctx = await createTestApp({ ...GOOGLE, EMAIL_SIGN_IN: 'false' });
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

  async function start(next?: string) {
    const res = await ctx.http().post('/v1/auth/google').set('Origin', ORIGIN).send(next ? { next } : {}).expect(200);
    const url = new URL(res.body.url);
    const cookie = res.headers['set-cookie']![0]!;
    return { url, cookie: cookie.split(';')[0]!, rawCookie: cookie };
  }

  it('offers only the ways in that work here', async () => {
    const res = await ctx.http().get('/v1/auth/options').expect(200);
    expect(res.body).toEqual({ email: false, google: true, turnstileSiteKey: null });
  });

  it('sends the browser to Google with state and PKCE, and remembers them in a short-lived httpOnly cookie', async () => {
    const { url, rawCookie } = await start();
    expect(url.origin + url.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      client_id: GOOGLE.GOOGLE_CLIENT_ID,
      redirect_uri: `${ORIGIN}/api/auth/google/callback`,
      response_type: 'code',
      scope: 'openid email',
      code_challenge_method: 'S256',
    });
    expect(rawCookie).toMatch(/^fl_oauth=.+; Max-Age=600; Path=\/api\/auth\/google; .*HttpOnly; SameSite=Lax/);
  });

  it('the first sign-in creates the account and a workspace; the next one finds the same account', async () => {
    let verifierSent = '';
    fakeRemote({
      token: (body) => {
        verifierSent = body.get('code_verifier')!;
        return body.get('code') === 'good-code' ? { id_token: idToken({ email: 'Ann@Example.com' }) } : { error: 'invalid_grant' };
      },
    });
    for (let round = 0; round < 2; round++) {
      const { url, cookie } = await start('/admin/somewhere');
      const res = await ctx.http().get(`/v1/auth/google/callback?code=good-code&state=${url.searchParams.get('state')}`).set('Cookie', cookie).expect(302);
      expect(res.headers.location).toBe(`${ORIGIN}/admin/somewhere`);
      const session = ([].concat(res.headers['set-cookie'] as never) as string[]).find((c: string) => c.startsWith('fl_session='))!.split(';')[0]!;
      const me = (await ctx.http().get('/v1/me').set('Cookie', session).expect(200)).body;
      expect(me.email).toBe('ann@example.com');
      expect(me.workspaces).toHaveLength(1);
      expect(me.workspaces[0].name).toBe("ann's workspace");
      expect(verifierSent).toHaveLength(43); // PKCE: the verifier went to Google, only its hash was in the URL
    }
    expect(await ctx.prisma.user.count()).toBe(1);
  });

  it('refuses a mismatched state, an unverified email, a token for another app, and says when the person cancelled', async () => {
    fakeRemote({ token: (body) => ({ id_token: idToken(body.get('code') === 'unverified' ? { email: 'a@example.com', email_verified: false } : { email: 'a@example.com', aud: 'someone-else' }) }) });
    const back = async (query: string, withCookie = true) => {
      const { url, cookie } = await start();
      const req = ctx.http().get(`/v1/auth/google/callback?${query.replace('STATE', url.searchParams.get('state')!)}`);
      if (withCookie) void req.set('Cookie', cookie);
      const res = await req.expect(302);
      expect(([].concat((res.headers['set-cookie'] ?? []) as never) as string[]).some((c: string) => c.startsWith('fl_session='))).toBeFalsy();
      return res.headers.location;
    };
    expect(await back('code=x&state=forged')).toBe(`${ORIGIN}/admin/login?error=google-failed`);
    expect(await back('code=x&state=STATE', false)).toBe(`${ORIGIN}/admin/login?error=google-failed`);
    expect(await back('code=unverified&state=STATE')).toBe(`${ORIGIN}/admin/login?error=google-failed`);
    expect(await back('code=other-app&state=STATE')).toBe(`${ORIGIN}/admin/login?error=google-failed`);
    expect(await back('error=access_denied&state=STATE')).toBe(`${ORIGIN}/admin/login?error=google-cancelled`);
    expect(await ctx.prisma.user.count()).toBe(0);
  });

  it('lands only on admin pages, whatever next says', async () => {
    await ctx.http().post('/v1/auth/google').set('Origin', ORIGIN).send({ next: '//evil.example' }).expect(422);
    await ctx.http().post('/v1/auth/google').set('Origin', ORIGIN).send({ next: '/adminfoo' }).expect(422);
  });
});

describe('Turnstile bot check', () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  beforeAll(async () => {
    ctx = await createTestApp({ ...GOOGLE, ...TURNSTILE });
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

  it('gives the page its public site key', async () => {
    expect((await ctx.http().get('/v1/auth/options').expect(200)).body.turnstileSiteKey).toBe(TURNSTILE.TURNSTILE_SITE_KEY);
  });

  it('every way in needs a token Cloudflare accepts for our hostname', async () => {
    const seen: string[] = [];
    fakeRemote({
      siteverify: (body) => {
        seen.push(body.get('response')!);
        const token = body.get('response');
        return token === 'ok' ? { success: true, hostname: 'localhost' } : token === 'elsewhere' ? { success: true, hostname: 'evil.example' } : { success: false, 'error-codes': ['invalid-input-response'] };
      },
    });
    for (const [path, extra] of [['/v1/auth/sandbox', {}], ['/v1/auth/magic-link', { email: 'a@example.com' }], ['/v1/auth/google', {}]] as const) {
      await post(path, extra).expect(403);
      await post(path, { ...extra, turnstileToken: 'bad' }).expect(403);
      await post(path, { ...extra, turnstileToken: 'elsewhere' }).expect(403);
      await post(path, { ...extra, turnstileToken: 'ok' }).expect((res) => expect(res.status).toBeLessThan(300));
    }
    expect(seen).toEqual(['bad', 'elsewhere', 'ok', 'bad', 'elsewhere', 'ok', 'bad', 'elsewhere', 'ok']);
  });

  it('the read-only demo needs the check too, and its viewers then get an editable copy without a second one', async () => {
    fakeRemote({ siteverify: (body) => ({ success: body.get('response') === 'ok', hostname: 'localhost' }) });
    await post('/v1/auth/demo', {}).expect(403);
    await ctx.prisma.user.create({ data: { email: 'demo@funnel-lab.dev' } });
    const res = await post('/v1/auth/demo', { turnstileToken: 'ok' }).expect(204);
    const cookie = res.headers['set-cookie']![0]!.split(';')[0]!;
    await ctx.http().post('/v1/auth/sandbox').set('Origin', ORIGIN).set('Cookie', cookie).send({}).expect(200);
    // A made-up cookie is not a session: the check still applies.
    await ctx.http().post('/v1/auth/sandbox').set('Origin', ORIGIN).set('Cookie', `fl_session=${'x'.repeat(43)}`).send({}).expect(403);
  });

  it('fails closed when Cloudflare cannot be reached', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('fetch failed'));
    const res = await post('/v1/auth/sandbox', { turnstileToken: 'ok' }).expect(503);
    expect(res.body.detail).toMatch(/bot check/);
  });
});
