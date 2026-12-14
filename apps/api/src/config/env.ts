import { z } from 'zod';

/** Fail fast on startup instead of failing on the first request that needs a missing variable. */
const Env = z
  .object({
    /**
     * Required, no default: a deploy that forgets it must not silently run in development mode
     * (sign-in links in API responses, no Secure cookie, no HSTS).
     */
    NODE_ENV: z.enum(['development', 'test', 'production']),
    PORT: z.coerce.number().int().default(4000),
    DATABASE_URL: z.string().min(1),
    /** Connections per process. Size the worker's webhook concurrency against it (worker.host.ts). */
    DATABASE_POOL_SIZE: z.coerce.number().int().min(2).max(100).default(10),
    REDIS_URL: z.string().regex(/^rediss?:\/\//, 'Must be a redis:// or rediss:// URL'),
    APP_URL: z.url(),
    SESSION_TTL_DAYS: z.coerce.number().int().positive().default(14),
    /**
     * How many proxies in front of the API append to (or set) X-Forwarded-For; rate limits use the client IP.
     * The Next.js rewrite forwards the header unchanged and does not count. Required in production (see ADR-009).
     */
    TRUST_PROXY_HOPS: z.coerce.number().int().min(0).optional(),
    /** Dev convenience: run the queue worker inside the API process. Production runs it as a separate process. */
    EMBEDDED_WORKER: z.stringbool().default(false),
    /** How often the outbox relay looks for new rows. 0 disables the loop (tests call it by hand). */
    OUTBOX_POLL_MS: z.coerce.number().int().min(0).default(500),
    /** Shared with the web app: lets the worker tell Next.js to re-render a funnel's pages after publish. */
    REVALIDATE_SECRET: z.preprocess((v) => (v === '' ? undefined : v), z.string().min(24, 'Use at least 24 random characters').optional()),
    /** Bearer token for GET /v1/ops/queues. Unset or empty → the endpoint answers 404. */
    OPS_TOKEN: z.preprocess((v) => (v === '' ? undefined : v), z.string().min(24, 'Use at least 24 random characters').optional()),
    /** Which PaymentProvider handles checkouts and webhooks (ADR-004). Only the fake one ships until sandbox keys exist. */
    PAYMENT_PROVIDER: z.enum(['fake']).default('fake'),
    /** FakeProvider signs its webhooks with this (HMAC-SHA256). Required in production; dev and tests get a fixed one. */
    FAKE_PROVIDER_SECRET: z.preprocess((v) => (v === '' ? undefined : v), z.string().min(24, 'Use at least 24 random characters').optional()),
    /** Where FakeProvider delivers webhooks. Defaults to this API itself. */
    FAKE_PROVIDER_WEBHOOK_URL: z.url().optional(),
    /** Chaos mode: every webhook is delivered twice, with random delays, so events arrive duplicated and out of order. */
    FAKE_PROVIDER_CHAOS: z.stringbool().default(false),
    /**
     * Off on the public demo until an email provider is configured: the sign-in form then says so (503) instead of
     * promising a link that never arrives. Reviewers use the read-only demo workspace.
     */
    EMAIL_SIGN_IN: z.stringbool().default(true),
    /** Google sign-in (OAuth 2.0 web client). Both or neither; unset → no Google button. */
    GOOGLE_CLIENT_ID: z.preprocess((v) => (v === '' ? undefined : v), z.string().min(10).optional()),
    GOOGLE_CLIENT_SECRET: z.preprocess((v) => (v === '' ? undefined : v), z.string().min(10).optional()),
    /** Cloudflare Turnstile bot check on every way in. Both or neither; unset → no check (development, tests). */
    TURNSTILE_SITE_KEY: z.preprocess((v) => (v === '' ? undefined : v), z.string().min(10).optional()),
    TURNSTILE_SECRET_KEY: z.preprocess((v) => (v === '' ? undefined : v), z.string().min(10).optional()),
    /**
     * Shared with the web app, which stamps it on every request it proxies. When set, requests without it are refused
     * (except health checks and signed webhooks): the API's own URL is public, and a direct call could otherwise forge
     * X-Forwarded-For and dodge the per-IP rate limits. Required in production.
     */
    EDGE_PROXY_SECRET: z.preprocess((v) => (v === '' ? undefined : v), z.string().min(24, 'Use at least 24 random characters').optional()),
  })
  .superRefine((env, ctx) => {
    for (const [a, b] of [['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET'], ['TURNSTILE_SITE_KEY', 'TURNSTILE_SECRET_KEY']] as const) {
      if (!env[a] !== !env[b]) ctx.addIssue({ code: 'custom', path: [env[a] ? b : a], message: `Set together with ${env[a] ? a : b}` });
    }
    // 0 is wrong behind a CDN (every visitor shares one bucket), too many lets clients spoof their IP: no safe guess.
    if (env.NODE_ENV === 'production' && !env.EDGE_PROXY_SECRET) {
      ctx.addIssue({ code: 'custom', path: ['EDGE_PROXY_SECRET'], message: 'Required in production (the same value as in the web app)' });
    }
    if (env.NODE_ENV === 'production' && env.TRUST_PROXY_HOPS === undefined) {
      ctx.addIssue({ code: 'custom', path: ['TRUST_PROXY_HOPS'], message: 'Required in production' });
    }
    // A known secret would let anyone forge "payment succeeded" webhooks.
    if (env.NODE_ENV === 'production' && env.PAYMENT_PROVIDER === 'fake' && !env.FAKE_PROVIDER_SECRET) {
      ctx.addIssue({ code: 'custom', path: ['FAKE_PROVIDER_SECRET'], message: 'Required in production' });
    }
    // The worker delivers the webhooks; in production it is a separate process, so "localhost" would be wrong.
    if (env.NODE_ENV === 'production' && env.PAYMENT_PROVIDER === 'fake' && !env.FAKE_PROVIDER_WEBHOOK_URL) {
      ctx.addIssue({ code: 'custom', path: ['FAKE_PROVIDER_WEBHOOK_URL'], message: 'Required in production: the public URL of POST /v1/webhooks/fake' });
    }
  })
  .transform((env) => ({
    ...env,
    TRUST_PROXY_HOPS: env.TRUST_PROXY_HOPS ?? 0,
    FAKE_PROVIDER_SECRET: env.FAKE_PROVIDER_SECRET ?? 'dev-only-fake-provider-secret-not-for-production',
    FAKE_PROVIDER_WEBHOOK_URL: env.FAKE_PROVIDER_WEBHOOK_URL ?? `http://localhost:${env.PORT}/v1/webhooks/fake`,
  }));
export type Env = z.infer<typeof Env>;

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const parsed = Env.safeParse(source);
  if (!parsed.success) {
    const lines = parsed.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`Invalid environment:\n${lines}`);
  }
  return parsed.data;
}

export const ENV = Symbol('ENV');
