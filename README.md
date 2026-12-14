# Funnel Lab

Build subscription quiz funnels, take payments in a sandbox and run A/B tests with honest statistics.
A full-stack portfolio project: **Next.js 16 · NestJS 12 · PostgreSQL · Redis · BullMQ · Prisma · zod**.

> **Disclaimer.** This is a demo product, built independently as a personal portfolio project. It is not affiliated with, endorsed by or based on any employer's or client's code, data, designs or products. All content and numbers are fictional sample data, and no real payments are taken.

> **Status: week 4 of 4.** Funnels, payments in a sandbox, A/B tests, end-to-end traces and a load test are done.
> **Live demo:** https://funnel-lab-nine.vercel.app/demo/fitness-quiz · admin: https://funnel-lab-nine.vercel.app/admin/login
> → «Try the demo: your own workspace», or straight to https://funnel-lab-nine.vercel.app/admin/demo: either way you get a
> private copy of the demo you can change (deleted after 24 h). Free tiers (Vercel + Render + Neon): the first admin request after a quiet spell
> can take up to a minute while the API wakes up. How it is deployed: [docs/deploy.md](docs/deploy.md).
>
> 📐 **How it all works and why: [docs/architecture.md](docs/architecture.md)** · plan: [docs/SPEC.md](docs/SPEC.md)

## What works today

- **Accounts**: sign up with **email and password** (scrypt) or **Google** (OAuth code flow with PKCE, done by the API); a new
  account starts with the sample funnels and A/B tests and keeps everything you create. Google takes over an unconfirmed
  password account for the real owner of the address,
  **magic links** where email is configured, and a **Cloudflare Turnstile** bot check on every way in. Cookie sessions.
  The admin says when the free-tier API is waking up instead of looking frozen. For reviewers, no email needed: a **personal demo sandbox** (a copy of the demo
  with full rights, deleted after 24 hours); the link `/admin/demo` opens one too.
- **Funnel editor**: the config as JSON (line numbers, problems highlighted on their lines, copy / paste / format) side by side
  with a field-by-field form of the same draft; both run the API's checks on every keystroke.
- **Workspaces and roles**: owners edit, viewers read; other workspaces are invisible (404, not 403).
- **Funnel editor**: the config is checked live in the browser with the same zod schemas the API uses.
  A draft with a broken graph can be saved, but only a valid graph can be published.
- **Immutable published versions**, with a row lock so parallel publishes never get the same version number.
- **Optimistic locking**: two tabs editing the same funnel → the second save gets a conflict instead of silently overwriting,
  and publishing from a stale tab is refused, so nobody ships a draft they have not seen.
- **Public funnel API with a Redis cache**: cache-aside with a mutable "live version" pointer and immutable version configs,
  fail-open when Redis is down, single-flight against stampedes, `ETag`/`304` and CDN cache headers.
- **Background jobs**: BullMQ queues and a separate worker process; jobs that must not be lost go through a
  **transactional outbox** in Postgres. Retries with jittered exponential backoff, dead-letter, graceful shutdown.
- **Security baseline**: rate limits shared across instances (Redis, atomic Lua), a per-email limit on sign-in links,
  CSRF origin check, deny-by-default sessions, 404 for foreign workspaces, `helmet`, 256 KB body cap.
- **Public funnel** (`/:ws/:slug`): rendered on the server and cached (ISR); the worker refreshes it right after a publish.
  Steps live at `/:ws/:slug/v/:version/:step`, so a visitor finishes the version they started. Every step the current one
  can lead to is prefetched while the visitor reads, so a click needs no network request. Branching, multi-choice limits,
  email and a paywall that repeats the visitor's answers back.
- **Events with consent**: nothing leaves the browser until the visitor allows it. Batches go out via `sendBeacon` to a
  first-party `/e`, are validated one by one, and are deduplicated by event id. The editor shows unique visitors per step.
- **CSP and performance budgets**: a strict CSP (no third-party scripts, `connect-src 'self'`, no framing), and Lighthouse
  budgets in CI: Performance ≥ 95, LCP ≤ 2.5 s, CLS 0, JS ≤ 150 KB on a throttled phone.
- **Payments** behind a `PaymentProvider` interface, with a FakeProvider that behaves like Paddle: a hosted test checkout,
  signed webhooks delivered asynchronously with retries, and a chaos mode (every webhook twice, random order).
  - **Checkout** takes `Idempotency-Key`: a double click or retry returns the same checkout. Plan and price come from the
    published version, never from the browser.
  - **Webhook inbox:** verify the signature, store each event once and queue its processing in one transaction, answer 200
    fast. The worker applies it with row locks.
  - **Subscription state machine** (trialing → active ⇄ past_due → canceled):
    - stale events are ignored;
    - an impossible transition is checked against the provider;
    - failures are retried, then marked dead, and an operator can replay them.
  - **Access** is granted only after the provider confirms. The editor shows paid conversions.
- **A/B tests between funnels** (ADR-005): a test splits an entry funnel's visitors after its first step between up to four
  funnels, by share (1–99 % per group) and traffic (1–100 %), for visitors who match conditions (UTM tag, country, first
  answer). Assignment is a hash of visitor and test, stored once; new groups or shares after a start begin a new run (earlier runs kept); a test ends by keeping A or shipping the winner; a funnel becomes an A/B variant in one click; start, pause, edit and
  delete from a list page and a test page. Results per group: provider-confirmed
  purchases split into trials and paid, revenue per visitor; the test's chosen metric is compared with a 95 % interval
  and p-value (two-proportion z-test; a seeded bootstrap for revenue), a **sample ratio mismatch** alarm and the
  sample size still needed, so nobody calls a test early. The math lives in `packages/stats`, tested against statistical tables.
- **Daily rollup** (ADR-006): a worker job recounts only the days that received events (watermark), because unique visitors
  do not add up; the funnel page's drop-off report reads it for any date range (≤ 90 days). Published versions load
  back into the editor; the thank-you page's copy is part of the funnel config.
- **One trace from the click to the processed webhook** (OpenTelemetry, ADR-008): the trace context rides along in the
  outbox row and the queue job, so a payment shows as one tree across Next.js, the API, the worker and the webhook.

  ![A payment as one trace in Jaeger](docs/img/trace-checkout-to-webhook.png)
- **Operability**: `/readyz` reports `degraded` (not down) without Redis; `/v1/ops/queues` (operators only, bearer token)
  shows queue depth, dead jobs, outbox lag and dead outbox rows.

## Why these pieces exist

Each part of the stack was added to solve a specific problem. The table shows what it changes in **scaling**
(handling more traffic with more instances), **maintenance** (making safe changes later) and **reliability**
(behaving well when something fails). The long version, with diagrams, is in [docs/architecture.md](docs/architecture.md).

| Pattern | Why it is here | Scaling | Maintenance | Reliability |
|---|---|---|---|---|
| **Shared zod contracts** (`packages/contracts`) | Web and API describe the same funnel, step and plan | — | A schema change shows up as type errors in both apps. The editor, the API and the worker use the same rules | Bad data is rejected at the edge (422), so it never reaches the database |
| **Immutable published versions** | Marketers edit drafts while visitors see a stable funnel | Immutable data can be cached anywhere for a long time | Rollback is "point at version N-1"; drafts and live funnels never mix | Visitors in the middle of a funnel never see a half-edited config |
| **Optimistic locking** (`revision`) | Two people (or tabs) edit the same funnel | No locks held between requests | One rule (`409` on a stale revision) instead of merge logic | Nobody silently overwrites someone else's work |
| **Redis cache-aside** with a mutable pointer and immutable version keys | The public funnel is the hottest read path | Most reads skip Postgres, so the database keeps its capacity for writes. API instances share one warm cache | Only one small key is ever invalidated; version keys never need it | Fails open: without Redis, reads go to Postgres (`X-Cache: BYPASS`). Single-flight stops stampedes, TTL jitter avoids mass expiry |
| **BullMQ queues + a separate worker process** | Slow or flaky work (emails, cache invalidation, later webhooks and rollups) must not run inside a request | API and workers scale independently: API by traffic, workers by queue depth. Separate queues keep a slow email provider from blocking anything else | One codebase, two entry points. Every job has a typed, validated payload in one registry (`queue/jobs.ts`) | Retries with jittered exponential backoff, a dead-letter set, graceful shutdown on deploy |
| **Transactional outbox** | "Saved the data, lost the job" (or the reverse) cannot be allowed | Relays use `FOR UPDATE SKIP LOCKED`, so any number of workers share the work | A new reliable side effect is one `outbox.add(tx, …)` call in the existing transaction | A job exists if and only if its data committed. If Redis is down, jobs wait in Postgres. Duplicates are dropped by job id |
| **Rate limits in Redis** (atomic Lua) | Brute force, email bombing, scraping | Limits hold across all instances, unlike in-memory counters that allow N × limit | One `RateLimiter` serves the global guard and per-email limits | Fails open during a Redis outage; `429` comes with `Retry-After` |
| **Layered auth** (deny-by-default sessions, `Origin` CSRF check, workspace guard) | Admin data is multi-tenant | Stateless guards, one indexed lookup per request | New routes are protected by default; `@Public()` is an explicit, reviewable opt-out | Foreign workspaces return 404 (no enumeration). IDOR and CSRF are covered by tests |
| **Health endpoints with degradation** (`/healthz`, `/readyz`, `/v1/ops/queues`) | Deploys and load balancers need truthful signals | The load balancer only removes instances that are really broken | One place to look during an incident: queue depth, dead jobs, outbox lag | A shared Redis outage reports `degraded` instead of taking every instance out of rotation |
| **ISR + version in the URL** | Visitors from ads need a fast page, and a publish must not change a funnel under someone's feet | Funnel pages are served from Next's cache, not rendered per visitor; old versions' steps are immutable and cache forever | Publish → outbox job → `revalidateTag`: one path, retried like any job | A visitor mid-funnel keeps their version; if the API is down, cached pages still load |
| **Batched, idempotent events** (`sendBeacon` → `/e`) | Analytics must not slow the funnel or double count | One request per interaction batch; inserts skip duplicates instead of locking | One event schema in `contracts`, checked against the published version | Beacons survive tab close; retries cannot create duplicates; bad events are dropped one by one, not the whole batch |
| **Consent before tracking** | Privacy law and user trust | — | One small module owns consent, the visitor cookie and the event queue | No cookie and no request until "Allow"; "No" drops what was queued |
| **Idempotency-Key** on checkout | Double clicks and network retries must never create two payments | The key is claimed in Postgres before the provider is called, so it holds across instances | One `IdempotencyService.run(scope, key, body, work)` for any unsafe operation | Repeat → same answer; same key with another body → 422; a failed attempt releases the key |
| **Webhook inbox** + state machine (ADR-003) | Providers deliver at least once, out of order, and retry when we are slow | The endpoint only verifies, stores and queues; processing scales with workers | Each step is small and tested on its own: signature, inbox insert, snapshot apply, transition table | Nothing is lost (stored before processing); duplicates hit a unique key; "newer state wins" converges regardless of order; dead rows get a runbook and replay |
| **PaymentProvider interface** (ADR-004) | No payment sandbox from Ukraine yet, and the provider must stay replaceable | — | Paddle is one adapter away; FakeProvider gives a working demo and realistic tests | Chaos mode proves the flow survives duplicates and reordering end to end |
| **RFC 9457 errors** | One error format for every client | — | The frontend has one error handler; field issues come with paths | No stack traces or SQL leak to clients |

## Architecture

```mermaid
flowchart LR
  V["Visitor<br/>public funnel"] --> W
  M["Marketer<br/>admin"] --> W
  W["Next.js 16 (Vercel)<br/>ISR funnel pages · admin<br/>rewrite /api → /v1"] --> A
  subgraph api["NestJS: one build, two entry points"]
    A["API<br/>guards · rate limits · zod"]
    K["Worker<br/>outbox relay · BullMQ consumers<br/>webhooks · rollup · revalidation"]
  end
  A --> P[("PostgreSQL<br/>source of truth<br/>outbox · webhook inbox")]
  A --> R[("Redis<br/>cache · rate limits · queues")]
  K --> P
  K --> R
  K -. revalidateTag .-> W
  A -- "checkout (Idempotency-Key)" --> PP["PaymentProvider<br/>FakeProvider today, Paddle adapter later"]
  PP -- "signed webhooks<br/>at least once, any order" --> A
  A -. OTLP .-> T["Jaeger / Grafana<br/>traces"]
  K -. OTLP .-> T
  C["packages/contracts<br/>zod schemas"] -.-> W
  C -.-> A
  S["packages/stats<br/>z-test · bootstrap · SRM"] -.-> A
```

Locally and in the free-tier demo the worker runs inside the API process (`EMBEDDED_WORKER=true`); in production
they are separate processes, so the API scales with traffic and the worker with queue depth.

**One payment, end to end.** Every arrow that can fail is retried, and none can charge twice or lose a state change:

```mermaid
sequenceDiagram
  participant B as Browser
  participant A as API
  participant P as Postgres
  participant Q as Worker
  participant F as Payment provider
  B->>A: POST /checkout + Idempotency-Key
  A->>P: claim the key (repeat → same answer)
  A->>F: create checkout (plan and price from the published version)
  A-->>B: hosted checkout URL
  F->>A: signed webhook (maybe twice, maybe out of order)
  A->>P: verify signature, insert into inbox + outbox in one transaction
  A-->>F: 200 fast
  Q->>P: take the row (FOR UPDATE SKIP LOCKED)
  Q->>P: apply state machine: trialing → active ⇄ past_due → canceled, newer state wins
  Note over B,Q: the visitor gets access only after the provider confirms
```

```
apps/web            Next.js: public funnels (ISR) and the admin
apps/api            NestJS: API and worker (two entry points), Prisma schema and migrations
packages/contracts  zod schemas shared by both: funnel config, DTOs, graph validation
packages/stats      A/B statistics: z-test, bootstrap, sample ratio mismatch, sample size
e2e/                Playwright end-to-end, Lighthouse budgets and k6 load tests
docs/               architecture (with diagrams), spec, deploy guide and architecture decision records
```

## Key decisions

- [ADR-001](docs/adr/001-monorepo-and-shared-contracts.md) — one set of zod contracts for types and runtime validation on both sides;
  drafts are shape-checked, publishing also checks the graph (orphans, cycles, one terminal paywall).
- [ADR-002](docs/adr/002-redis-bullmq-and-transactional-outbox.md) — Postgres is the truth, Redis is speed:
  cache-aside for published funnels, BullMQ for jobs, a transactional outbox so a job exists if and only if its data change committed.
- [ADR-005](docs/adr/005-experiments-assignment-and-exposure.md) — A/B between funnels: split after a shared first step,
  hash + stored assignment, conditions and traffic share, groups frozen at start, z-test + SRM + planned sample size;
- [ADR-006](docs/adr/006-daily-rollup.md) — raw events plus a daily rollup that recounts touched days (unique visitors do not add up);
- [ADR-008](docs/adr/008-opentelemetry-traces.md) — traces cross the outbox and the queue by storing `traceparent` with the data;
- [ADR-009](docs/adr/009-security-baseline-and-rate-limits.md) — layered security: rate limits in Redis (fail open, per IP and per email),
  CSRF, authorisation without enumeration, input limits, headers.
- [ADR-007](docs/adr/007-cookie-sessions-instead-of-jwt.md) — opaque sessions in `HttpOnly` cookies, only hashes in the database,
  same-origin API through a rewrite, `Origin` check against CSRF.

## Quality

- **127 tests**: unit tests for the funnel graph rules, request contracts and the A/B statistics (checked against tables); API integration tests against a **real Postgres and Redis**
  (single-use magic links, CSRF, forged cookies, workspace isolation, roles, optimistic locking, concurrent publishing,
  cache hit/miss/invalidation, fail-open and fail-fast, self-healing of corrupted cache entries, outbox atomicity, event validation (per event, no emails in props) and deduplication, version pinning (including a version requested before it was published), step stats, Next.js revalidation,
  deduplication and poison rows, the worker running a job, rate limits, and payments: idempotent checkout, signed webhooks, duplicates,
  reordering, impossible transitions, dead webhooks and replay, the subscription state machine; experiments: one running test
  per entry funnel under concurrent starts, edits and deletes by status, assignment by weight and traffic, conditions, first-step compatibility, results per group; the daily rollup recounting only touched days).
- **Playwright end-to-end tests** run the real stack (Next.js → NestJS + worker → Postgres + Redis) through a browser:
  sign-in and single-use links, sign-out, create → validate → save → publish, visitors seeing only published versions
  (and the new version right after publishing), conflicts between two tabs, the read-only demo, workspace isolation,
  CSRF, per-email rate limits, security and cache headers, non-Latin funnel names and the editor on a phone.
  The visitor side: the demo funnel from ad to paywall (branching, multi-choice limit, email, plan choice) with the admin's
  numbers moving by exactly one visitor; declining analytics sends nothing; events queued before consent are sent after
  "Allow"; a visitor keeps their version while a new one is published; friendly 404s and CSP headers.
  Payments with webhooks in chaos mode: pay → "You're in!" with the trial date and the admin's paid count +1; a declined
  card returns to the same plan with a message; a double click opens one checkout; opening the thank-you URL without
  paying grants nothing. A/B: an owner creates a test between two funnels with a UTM condition, visitors without the tag stay out, tagged visitors land in both funnels, the admin counts them, pauses, resumes and deletes.
- **Load test** (`pnpm load`, k6): one Node process on a laptop serves 2 200 req/s of mixed traffic (funnel reads, event
  batches, signed webhooks processed by the embedded worker) at p95 < 7 ms with no errors, under one core. At 4 000 req/s
  the process sits at its CPU ceiling (measured): reads stay fast (Redis), writes queue for database connections.
  Numbers, method and next steps: docs/architecture.md §12.
- **Performance budgets** (`pnpm perf`): Lighthouse on a production build checks three funnel pages, and a test proves
  the next steps are prefetched (a click makes no network request).
- Errors leave the API as RFC 9457 `application/problem+json`.
- CI on every push: typecheck, unit + integration tests with Postgres and Redis service containers, build, then the
  Playwright suite (report uploaded on failure).

## Run locally

Requirements: Node 24, pnpm 12, Docker (or a local PostgreSQL and Redis).

```bash
docker compose -f infra/docker-compose.yml up -d   # Postgres :5433, Redis :6380
pnpm install
cp apps/api/.env.example apps/api/.env       # point DATABASE_URL and TEST_DATABASE_URL at your Postgres
cp apps/web/.env.example apps/web/.env.local
pnpm db:migrate && pnpm db:seed               # schema + read-only demo workspace
pnpm dev                                      # web on :3000, API + embedded worker on :4000
```

Open http://localhost:3000/demo/fitness-quiz for the public demo funnel, http://localhost:3000/admin/login for the admin. Without email delivery, the sign-in link is shown on the page in development.

```bash
pnpm test        # unit + API integration tests (needs TEST_DATABASE_URL and TEST_REDIS_URL)
pnpm e2e         # Playwright: starts API (:4100) and web (:3100) itself, uses the test database
                 # first time: pnpm --filter @funnel-lab/e2e exec playwright install chromium
pnpm perf        # Lighthouse budgets for the public funnel (production build)
pnpm typecheck
pnpm build
```

## Roadmap

| Week | Scope |
|---|---|
| ✅ 1 | Monorepo, contracts, auth, workspaces, funnel editor, publishing, CI |
| ✅ 1½ | Redis cache, BullMQ + transactional outbox, worker process, rate limits in Redis, security headers |
| ✅ 2 | Public funnel renderer (ISR + prefetch of the next steps), version pinning, event ingestion, consent, CSP, Lighthouse budgets, step stats |
| ✅ 3 | Payments (FakeProvider, Paddle adapter when a sandbox is available), idempotent checkout, webhook inbox with retries, subscription state machine, runbook |
| ✅ 4 | A/B tests, rollup, dashboard with z-test and SRM check, OpenTelemetry, k6, live demo on Vercel + Render + Neon |

## What I would do next

The plan is done; these are the next steps, in the order I would take them, and why.

1. **A real payment provider.** Write the Paddle adapter behind `PaymentProvider` once a sandbox is available, run the
   same chaos e2e suite against it, and add its domains to the CSP. The interface and the inbox were built for this,
   so it should be one adapter and no changes to the state machine.
2. **Real email.** An `EmailSender` adapter for Resend or SES, so magic links work on the demo without the sandbox
   shortcut, plus bounce handling.
3. **Production observability.** Export traces to Grafana Cloud (environment variables only), add RED metrics
   (rate, errors, duration) per route and queue, and alert on outbox lag, dead jobs and dead webhooks rather than on CPU.
4. **Funnel product features.** A visual graph editor next to the JSON and the form, and localisation of a funnel.
   The shared contracts and immutable versions make both additive changes.
5. **Statistics people can trust earlier.** Sequential testing (or CUPED) so a test can be stopped safely before the
   planned sample size, and guardrail metrics such as refunds.
6. **At 100× traffic.** Partition the events table by day, read reports from a replica, move event ingestion into its own
   small service, put analytics in ClickHouse, and move to Redis Cluster. The load test already shows where the limit is:
   writes wait for database connections, so a connection pooler (PgBouncer) comes first.
7. **Paid infrastructure.** A separate worker process instead of the embedded one, so a sleeping free-tier API stops
   delaying jobs, and zero-downtime migrations (expand → migrate → contract) in the deploy pipeline.
