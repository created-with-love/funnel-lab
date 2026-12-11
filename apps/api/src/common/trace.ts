import { context, propagation, SpanKind, SpanStatusCode, trace } from '@opentelemetry/api';

/**
 * Trace context across the asynchronous hops: request → outbox row → BullMQ job → handler (→ HTTP call → next
 * request). Each hop stores the W3C `traceparent` of the span that created it, and the consumer continues that trace,
 * so one trace shows a checkout from the browser click to the processed webhook.
 */
export const TRACE_KEY = '_trace';

/** `traceparent` of the active span, if there is one (no SDK → undefined). */
export function currentTraceparent(): string | undefined {
  const carrier: Record<string, string> = {};
  propagation.inject(context.active(), carrier);
  return carrier['traceparent'];
}

const tracer = trace.getTracer('funnel-lab');

/** Runs a job handler in a span that continues the trace of whoever queued the job. */
export function inJobSpan<T>(name: string, traceparent: unknown, attributes: Record<string, string | number>, fn: () => Promise<T>): Promise<T> {
  const parent = typeof traceparent === 'string' ? propagation.extract(context.active(), { traceparent }) : context.active();
  return tracer.startActiveSpan(`job ${name}`, { kind: SpanKind.CONSUMER, attributes }, parent, async (span) => {
    try {
      return await fn();
    } catch (err) {
      span.recordException(err as Error);
      span.setStatus({ code: SpanStatusCode.ERROR, message: (err as Error).message });
      throw err;
    } finally {
      span.end();
    }
  });
}
