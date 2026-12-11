import { z } from 'zod';

/**
 * Every background job in one place: which queue it runs on and what its payload looks like.
 * Producers get typed `add()` calls; the worker re-validates the payload before running it,
 * because a job may have been written by an older (or newer) version of the code.
 */
export const JOBS = {
  /** A new version went live: drop cached pointers so visitors see it right away. */
  'funnel.published': {
    queue: 'funnels',
    payload: z.object({ funnelId: z.uuid(), workspace: z.string(), slug: z.string(), version: z.number().int().min(1) }),
  },
  /** Sign-in email. Not on the outbox: it holds a live token, and the user can simply ask again. */
  'email.magic-link': {
    queue: 'email',
    payload: z.object({ to: z.email(), link: z.url() }),
  },
  /** A stored webhook (WebhookInbox row) → apply it to our subscription state. Via the outbox, in the same transaction as the row. */
  'webhook.process': {
    queue: 'webhooks',
    payload: z.object({ inboxId: z.uuid() }),
    // A paid customer waits on this: ride out a database or deploy outage of up to ~1 hour before giving up.
    // 15 attempts with the 10-minute backoff cap ≈ 35–60 minutes in total.
    attempts: 15,
  },
  /** Every 5 minutes: re-queue stored webhooks whose job was lost (Redis data loss) before it ever ran. */
  'webhook.sweep': {
    queue: 'maintenance',
    payload: z.object({}),
  },
  /**
   * FakeProvider's side (it stands in for an external provider): sign and POST one webhook to our endpoint.
   * A failed delivery is retried with backoff, like a real provider does.
   */
  'fake-provider.deliver': {
    queue: 'fake-provider',
    payload: z.object({ event: z.record(z.string(), z.unknown()) }),
  },
  /** Every minute: recount the days that received analytics events into the daily rollup (ADR-006). */
  'analytics.rollup': {
    queue: 'maintenance',
    payload: z.object({}),
  },
  /** Hourly housekeeping: dispatched outbox rows older than 7 days, expired sessions and sign-in tokens, old idempotency keys. */
  'outbox.cleanup': {
    queue: 'maintenance',
    payload: z.object({}),
  },
} as const;

export type JobName = keyof typeof JOBS;
export type JobPayload<N extends JobName> = z.infer<(typeof JOBS)[N]['payload']>;

/** Separate queues so a slow email provider never delays cache invalidation or payment webhooks. */
export const QUEUES = ['funnels', 'email', 'maintenance', 'webhooks', 'fake-provider'] as const;
export type QueueName = (typeof QUEUES)[number];

/** Default retries: 8 attempts ≈ 2 minutes in total (0.5 s doubling). Jobs that must survive longer set their own. */
export const MAX_ATTEMPTS = 8;
export const attemptsFor = (name: string) => (JOBS as Record<string, { attempts?: number }>)[name]?.attempts ?? MAX_ATTEMPTS;

/**
 * Exponential backoff with "full jitter": a random delay between half and the whole of
 * min(cap, base · 2^(attempt-1)). Jitter spreads retries out so a recovering dependency
 * is not hit by every failed job at the same moment.
 * Attempt 1 → 0.5–1 s, 2 → 1–2 s, … 8 → capped at 5–10 min.
 */
export function backoffDelay(attemptsMade: number, random = Math.random, baseMs = 1000, capMs = 10 * 60_000): number {
  const ceiling = Math.min(capMs, baseMs * 2 ** Math.max(0, attemptsMade - 1));
  return Math.round(ceiling / 2 + random() * (ceiling / 2));
}
