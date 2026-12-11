import { trace } from '@opentelemetry/api';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { currentTraceparent, TRACE_KEY } from '../src/common/trace';
import { QueueService } from '../src/queue/queue.service';
import { startTracing } from '../src/tracing';
import { createTestApp, resetDb } from './app';

// Production setup without a collector (no OTEL_EXPORTER_OTLP_ENDPOINT): nothing is exported, but ids must still flow,
// or an API without a collector would break the traces of a worker that has one.
delete process.env['OTEL_EXPORTER_OTLP_ENDPOINT'];
startTracing('test');
let ctx: Awaited<ReturnType<typeof createTestApp>>;

beforeAll(async () => {
  ctx = await createTestApp();
  await resetDb(ctx.prisma, ctx.redis);
});
afterAll(async () => {
  await ctx.app.close();
});

describe('tracing without a collector', () => {
  it('spans still have ids, and a job added directly to the queue carries the trace', async () => {
    const tracer = trace.getTracer('test');
    const { traceId, job } = await tracer.startActiveSpan('request', async (span) => {
      const added = await ctx.app.get(QueueService).add('webhook.sweep', {});
      span.end();
      return { traceId: span.spanContext().traceId, job: added };
    });
    expect(traceId).not.toBe('00000000000000000000000000000000');
    expect(job.data[TRACE_KEY]).toMatch(new RegExp(`^00-${traceId}-[0-9a-f]{16}-01$`));
    expect(currentTraceparent()).toBeUndefined(); // outside any span: nothing to continue
  });
});
