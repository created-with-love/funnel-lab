# ADR-002: Redis for cache and queues, with a transactional outbox in Postgres

- Status: accepted (replaces the earlier draft "pg-boss instead of Redis")
- Date: 2026-12-11

## Context

Two needs arrived together:

1. **Cache.** Public funnel pages are the hottest read path. Each visit needs "which version is live" and
   the config of that version. Both come from Postgres, which also takes all admin writes and, later, events.
2. **Background jobs.** Publishing must invalidate caches; sign-in emails should not be sent inside the HTTP request;
   payment webhooks (week 3) need retries with backoff and a dead-letter queue; rollups need a schedule.

The first draft used pg-boss (a queue inside Postgres) to enqueue a job in the same transaction as the data.
That is correct but leaves the cache unsolved and is a less common stack in teams we want to work with.

## Decision

- **Redis** (one instance) for the cache, rate-limit counters and **BullMQ** queues.
- **Cache-aside** for public funnels, with two kinds of keys:
  - pointer `pub:funnel:{ws}:{slug}` → live version (mutable: 5 min TTL, dropped on publish; misses cached 30 s);
  - version `pub:funnel-version:{id}:{v}` → config (immutable: 24 h TTL, never invalidated).
  The cache fails open (Redis down → read Postgres), coalesces concurrent misses in-process and adds ±10 % TTL jitter.
  While the connection is down, Redis is not called at all (`status !== 'ready'`), so an outage costs ~0 ms per
  request instead of one 300 ms command timeout per call. Cached values are validated on read (pointer shape,
  `FunnelConfig` for versions); an unreadable entry is deleted and reloaded. A missing version is cached for 30 s, not 24 h.
- **Transactional outbox** for jobs that must not be lost: the business transaction inserts an `OutboxMessage` row;
  a relay in the worker process moves rows to BullMQ (`FOR UPDATE SKIP LOCKED`, batch of 100) with
  `jobId = row id`, then marks them dispatched. Duplicates from a crash between the two steps are dropped by BullMQ.
  Failures are split in two: if the queue's Redis connection is down, the batch stops and the attempt is not counted
  (an outage must not kill rows); if Redis is up and one row still fails (e.g. a queue this version does not know),
  that row is skipped so it cannot block the rows behind it, and after 10 attempts it is parked as dead
  (kept in the table, ignored by the relay, counted as `outbox.dead` in `/v1/ops/queues`; retry by resetting `attempts`).
- **Direct enqueue** for jobs the user can retry themselves (the sign-in email). It holds a live token, so it
  does not belong in a table that is kept for a week; it is removed from Redis once sent.
- **Separate queues** (`funnels`, `email`, `maintenance`, later `webhooks`) with their own concurrency,
  so a slow email provider never delays cache invalidation or payments.
- **Retries:** 8 attempts, exponential backoff with full jitter, capped at 10 min. Invalid payloads throw
  `UnrecoverableError` and skip retries. Failed jobs stay 7 days: that is the dead-letter queue.
- **Processes:** API and worker share one NestJS codebase and two entry points (`main.ts`, `main.worker.ts`).
  In development the worker runs inside the API process (`EMBEDDED_WORKER=true`).
- Redis runs with `maxmemory-policy noeviction`: BullMQ keys must never be evicted. Every cache key has a TTL instead.

## Consequences

- One more piece of infrastructure to run, monitor and pay for (Upstash / Railway Redis on the free tier).
- Publish → visible: immediate for the author (the API also deletes the pointer right after commit), and the
  outbox job deletes it again one relay poll later (≤ 500 ms). That second delete narrows the cache-aside race where a
  reader loads the old pointer just before the commit and writes it back after the first delete; a reader slower than
  that can still re-cache the old pointer until its 5 min TTL. A version check on write would close it fully.
- Shutdown waits up to 10 s for running jobs; with Redis down BullMQ's close would wait forever, so the worker exits
  anyway and an interrupted job is retried as stalled.
- Readiness treats Postgres as the only hard dependency. Without Redis, reads and admin work go on
  (cache and rate limits fail open); sign-in emails answer 503 and outbox rows wait in Postgres.
- At-least-once delivery means every handler must be idempotent. This is enforced by review and by tests.

## Alternatives considered

- **pg-boss** — enqueue in the same transaction without an outbox. Simpler for jobs, no answer for caching.
- **Outbox + Kafka / RabbitMQ** — the right tool for many consumers or cross-service events; overkill for one service.
- **In-memory cache** — no invalidation across instances, and each instance warms up on its own.
