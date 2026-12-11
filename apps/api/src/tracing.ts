/**
 * OpenTelemetry for the API and the worker (docs/architecture.md → "Трейси", ADR-008). Imported first by main.ts and
 * main.worker.ts, before express, pg or ioredis are loaded, so their instrumentations can patch them.
 *
 * A tracer provider is always registered, so spans get real ids and `traceparent` is stored in outbox rows and jobs
 * even where nothing is exported: a worker that exports can still continue the API's traces. Spans leave the process
 * only when OTEL_EXPORTER_OTLP_ENDPOINT is set (a local Jaeger via `docker compose --profile tracing`, or Grafana Cloud).
 */
import { W3CTraceContextPropagator } from '@opentelemetry/core';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { ExpressInstrumentation } from '@opentelemetry/instrumentation-express';
import { HttpInstrumentation } from '@opentelemetry/instrumentation-http';
import { IORedisInstrumentation } from '@opentelemetry/instrumentation-ioredis';
import { PgInstrumentation } from '@opentelemetry/instrumentation-pg';
import { UndiciInstrumentation } from '@opentelemetry/instrumentation-undici';
import { NodeSDK } from '@opentelemetry/sdk-node';
import { BatchSpanProcessor, NoopSpanProcessor } from '@opentelemetry/sdk-trace';

export function startTracing(serviceName: string) {
  const endpoint = process.env['OTEL_EXPORTER_OTLP_ENDPOINT'];
  const sdk = new NodeSDK({
    serviceName: process.env['OTEL_SERVICE_NAME'] ?? serviceName,
    // Never an empty list: without a processor the SDK registers no provider and every span is a no-op without ids.
    spanProcessors: [endpoint ? new BatchSpanProcessor({ exporter: new OTLPTraceExporter() }) : new NoopSpanProcessor()],
    // Trace context only. No `baggage`: clients could otherwise make us forward arbitrary headers on outgoing calls.
    textMapPropagator: new W3CTraceContextPropagator(),
    instrumentations: [
      new HttpInstrumentation({
        // Load balancer health checks every few seconds would drown the interesting traces.
        ignoreIncomingRequestHook: (req) => /^\/(healthz|readyz)/.test(req.url ?? ''),
      }),
      // Node's fetch: the worker's outgoing calls (webhook delivery, revalidation) carry the trace onward.
      new UndiciInstrumentation(),
      new ExpressInstrumentation(),
      // Statement text only, never parameter values (they can hold emails). Only inside a request or a job:
      // the outbox relay polls every 500 ms and would otherwise produce a root span per poll.
      new PgInstrumentation({ enhancedDatabaseReporting: false, requireParentSpan: true }),
      // Commands without arguments (keys can contain ids, values can contain anything); same rule as pg.
      new IORedisInstrumentation({ dbStatementSerializer: (cmd) => cmd, requireParentSpan: true }),
    ],
  });
  sdk.start();
  // Known gap: this runs alongside Nest's shutdown, so spans that end during the job drain (≤ 10 s) may be dropped.
  const stop = () => void sdk.shutdown().catch(() => undefined);
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
}
