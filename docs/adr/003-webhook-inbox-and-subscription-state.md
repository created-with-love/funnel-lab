# ADR-003: Webhook inbox, idempotent checkout and the subscription state machine

- Status: accepted
- Date: 2026-12-11

## Context

Payment providers deliver webhooks at least once, in no guaranteed order, and retry when we answer slowly. A visitor can
double-click "pay" or retry after a network error. Either way, mistakes here mean double charges, lost purchases or access
without payment.

## Decision

1. **Idempotency-Key on checkout creation.** The key is claimed in Postgres (`INSERT … ON CONFLICT DO NOTHING`)
   *before* the provider is called, and the response is stored for 24 hours.
   - A repeat gets the stored response.
   - A concurrent repeat gets `409`.
   - The same key with a different body gets `422`.
   - A failed request releases the key.
   - A claim older than a minute without a response is treated as abandoned.
2. **Inbox.** The webhook endpoint verifies the signature (HMAC over the raw body, 5-minute timestamp tolerance, constant-time
   comparison). In one transaction it stores the event (`UNIQUE(provider, eventId)`, `ON CONFLICT DO NOTHING`) and writes an
   outbox row for `webhook.process`, then answers `200`. All processing happens in the worker.
3. **Processing.**
   - The worker locks the inbox row and the subscription row (`FOR UPDATE`).
   - It applies the provider's full subscription snapshot only if it is newer than ours (`providerUpdatedAt`); an older one
     is `ignored: Stale`. Whatever event arrives first creates the subscription.
   - If the transition is not allowed by the state machine, the worker fetches the current state from the provider and
     applies that if it is newer and allowed. Otherwise the event is `ignored` with the reason.
   - Transient errors are retried (15 attempts, jittered exponential backoff capped at 10 minutes: about 35–60 minutes,
     enough to ride out a deploy or a short database outage). The last failed attempt, or a payload that
     cannot be parsed, marks the row `dead`.
   - Operators list dead rows and replay them (`/v1/ops/webhooks`, bearer token).
   - A sweeper re-queues rows still `received` and never attempted after 10 minutes (a job lost with Redis data).
   - Worker concurrency for webhooks (4) is sized against the database pool (`DATABASE_POOL_SIZE`, 10): each job holds a
     transaction and may need a second connection for the provider lookup.
4. **State machine:** trialing → active ⇄ past_due → canceled (terminal); staying in a state is allowed (renewals).
   Access is derived, not stored:
   - trialing and active keep access until the period ends, plus one day for the renewal webhook to arrive;
   - canceled keeps access until the end of the paid period;
   - past_due gets 3 days of grace after the period ends.
5. **Only the webhook grants access.** The browser returning to `/thanks` proves nothing: that page polls the checkout until
   the processed webhook completes it.

## Alternatives

- **Process webhooks synchronously.** This is slower, the provider retries on timeouts, and work is lost if the process
  crashes mid-way.
- **Order events with a sequence number.** Providers do not offer one across event types; the snapshot timestamp they do send
  is enough.
- **Apply deltas ("status changed to X").** This breaks with reordering; full snapshots plus "newer wins" converge regardless of order.

## Consequences

- Duplicates, reordering and crashes converge to the provider's latest state. Tests cover each case against real Postgres.
- Calling the provider inside the processing transaction holds a row lock during an HTTP call. That is acceptable at this volume
  (only for contradictory events). At scale, fetch first, then lock and re-check.
- `IdempotencyKey` rows are cleaned hourly after 24 hours.
