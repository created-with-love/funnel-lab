# ADR-008: OpenTelemetry traces across the outbox and the queue

- Status: accepted
- Date: 2026-12-12

## Context

A payment touches the browser, Next.js, the API, the outbox, BullMQ, the (fake) provider, the webhook endpoint, the
inbox and a second job. Logs of each piece exist, but answering "why did this payment take 40 seconds" means joining
them by hand. HTTP auto-instrumentation alone breaks the chain at every asynchronous hop: the relay that moves outbox
rows runs later and in another process, so "the current context" there is the relay's, not the request's.

## Decision

- OpenTelemetry SDK in the API and the worker (`apps/api/src/tracing.ts`, loaded before anything else) with HTTP,
  `fetch` (undici), Express, pg and ioredis instrumentations (pg and Redis only inside a request or job);
  `@vercel/otel` in Next.js, which also propagates context to our API. There is no instrumentation for Nest 12 yet,
  so routes show up at the Express level.
- The trace context travels **with the data**: `OutboxMessage.traceparent` is written in the same transaction as the
  row; the relay copies it into the job (`_trace`, stripped by the payload schema); the worker opens a
  `job <name>` consumer span continuing it. Jobs added directly (not through the outbox) carry it too.
- The browser starts a trace (`traceparent`) for checkout and payment clicks, so one trace runs from the click to the
  processed webhook.
- Privacy: SQL text without parameters, Redis commands without arguments, no request bodies, and no query strings in
  the web app's spans (`/admin/verify?token=…` carries a live sign-in token). HTTP spans do record the client IP and
  User-Agent (standard semantic conventions); the tracing backend must be treated as holding personal data.
- Only W3C trace context is propagated (no `baggage`, so clients cannot make us forward arbitrary headers).
- A tracer provider is always registered; spans are exported only when `OTEL_EXPORTER_OTLP_ENDPOINT` is set (Jaeger
  locally via a compose profile, Grafana Cloud in production). Ids flow either way, so an API without a collector does
  not break the traces of a worker that has one.

## Alternatives

- **Span links instead of parent/child** for queue hops (the OTel messaging convention for batch consumers). Our jobs
  are one message each, and a single tree reads better; links can be added if batching arrives.
- **Correlation ids in logs only.** Cheaper, but no timing and no view of the whole path.
- **Vendor agents (Datadog, New Relic).** Lock-in; OTLP keeps the backend replaceable.

## Consequences

- A browser can send any `traceparent`, including the sampled flag: it can force its requests to be recorded, or hide
  them (flag off). With a sampler in production the incoming flag from browsers should be ignored
  (`ParentBased` only for trusted hops).
- The SDK shuts down alongside Nest's shutdown, so spans that end during the job drain on deploy (≤ 10 s) may be lost.
- Logs are not yet stamped with trace ids (next step: pino with `trace_id` in every line).
