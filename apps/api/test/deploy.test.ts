import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, OPS_TOKEN, ORIGIN } from './app';

const EDGE = 'test-edge-proxy-secret-0123456789';

/** Settings for the public demo deploy (docs/deploy.md). */
describe('public demo settings', () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  beforeAll(async () => {
    // Two proxies in front, as on the demo: Vercel's rewrite, then Render's load balancer.
    ctx = await createTestApp({ EMAIL_SIGN_IN: 'false', TRUST_PROXY_HOPS: '2', EDGE_PROXY_SECRET: EDGE });
  });
  afterAll(async () => {
    await ctx.app.close();
  });

  it('without an email provider, sign-in says so instead of promising a link', async () => {
    const res = await ctx.http().post('/v1/auth/magic-link').set('Origin', ORIGIN).set('x-edge-proxy-secret', EDGE).send({ email: 'someone@example.com' }).expect(503);
    expect(res.body.detail).toMatch(/read-only demo/);
  });

  it('the client IP check shows the address rate limits use, and a forged hop cannot change it', async () => {
    await ctx.http().get('/v1/ops/client-ip').set('x-edge-proxy-secret', EDGE).expect(401); // operators only
    const ip = (xff: string) =>
      ctx.http().get('/v1/ops/client-ip').set('x-edge-proxy-secret', EDGE).set('Authorization', `Bearer ${OPS_TOKEN}`).set('X-Forwarded-For', xff).expect(200);
    // client → Vercel (adds the client) → Render (adds Vercel): the client is two hops from the right.
    expect((await ip('203.0.113.7, 198.51.100.1')).body.ip).toBe('203.0.113.7');
    // A client that sends its own X-Forwarded-For only adds entries on the left: they are not trusted.
    expect((await ip('6.6.6.6, 203.0.113.7, 198.51.100.1')).body.ip).toBe('203.0.113.7');
  });

  it('only the web app may call the API: a direct call with a forged X-Forwarded-For is refused', async () => {
    const direct = await ctx.http().post('/v1/auth/demo').set('Origin', ORIGIN).set('X-Forwarded-For', '6.6.6.6, 7.7.7.7').expect(403);
    expect(direct.body.detail).toMatch(/web app/);
    await ctx.http().get('/v1/public/funnels/demo/x').set('x-edge-proxy-secret', 'wrong-secret-of-the-same-size-012').expect(403);
    // The platform's health checks and the provider's signed webhooks come straight here.
    await ctx.http().get('/healthz').expect(200);
    await ctx.http().post('/v1/webhooks/fake').send({}).expect(401); // reached the signature check, not the gate
  });
});
