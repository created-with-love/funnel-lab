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
  })
  .superRefine((env, ctx) => {
    // 0 is wrong behind a CDN (every visitor shares one bucket), too many lets clients spoof their IP: no safe guess.
    if (env.NODE_ENV === 'production' && env.TRUST_PROXY_HOPS === undefined) {
      ctx.addIssue({ code: 'custom', path: ['TRUST_PROXY_HOPS'], message: 'Required in production' });
    }
  })
  .transform((env) => ({ ...env, TRUST_PROXY_HOPS: env.TRUST_PROXY_HOPS ?? 0 }));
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
