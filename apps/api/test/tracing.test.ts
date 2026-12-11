import { randomUUID } from 'node:crypto';
import { trace } from '@opentelemetry/api';
import { NodeSDK } from '@opentelemetry/sdk-node';
import { InMemorySpanExporter, SimpleSpanProcessor } from '@opentelemetry/sdk-trace';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { inJobSpan, TRACE_KEY } from '../src/common/trace';
import { OutboxService } from '../src/outbox/outbox.service';
import { QueueService } from '../src/queue/queue.service';
import { OutboxRelay } from '../src/worker/outbox.relay';
import { WorkerModule } from '../src/worker/worker.module';
import { createTestApp, resetDb, testEnv } from './app';
import { Test } from '@nestjs/testing';

const exporter = new InMemorySpanExporter();
const sdk = new NodeSDK({ spanProcessors: [new SimpleSpanProcessor({ exporter })], instrumentations: [] });
let ctx: Awaited<ReturnType<typeof createTestApp>>;
let relay: OutboxRelay;
let worker: Awaited<ReturnType<ReturnType<typeof Test.createTestingModule>['compile']>>;

beforeAll(async () => {
  sdk.start();
  ctx = await createTestApp();
  worker = await Test.createTestingModule({ imports: [WorkerModule.forRoot(testEnv())] }).compile();
  relay = worker.get(OutboxRelay); // not started: the test drives it
});
afterAll(async () => {
  await worker.close();
  await ctx.app.close();
  await sdk.shutdown();
});
beforeEach(async () => {
  await resetDb(ctx.prisma, ctx.redis);
  exporter.reset();
});

describe('tracing across the outbox and the queue', () => {
  it('a job continues the trace of the request that wrote its outbox row', async () => {
    const tracer = trace.getTracer('test');
    const inboxId = randomUUID();
    const request = await tracer.startActiveSpan('POST /v1/webhooks/fake', async (span) => {
      await ctx.prisma.$transaction((tx) => ctx.app.get(OutboxService).add(tx, 'webhook.process', { inboxId }));
      span.end();
      return span.spanContext();
    });

    const row = await ctx.prisma.outboxMessage.findFirstOrThrow();
    expect(row.traceparent).toBe(`00-${request.traceId}-${request.spanId}-01`);

    // The relay runs later, in another process and without that request's context: the job still carries it.
    await relay.dispatchBatch();
    const [job] = await ctx.app.get(QueueService).get('webhooks').getJobs(['waiting', 'delayed']);
    expect(job!.data[TRACE_KEY]).toBe(row.traceparent);

    await inJobSpan('webhook.process', job!.data[TRACE_KEY], {}, async () => undefined);
    const consumer = exporter.getFinishedSpans().find((s) => s.name === 'job webhook.process')!;
    expect(consumer.spanContext().traceId).toBe(request.traceId);
    expect(consumer.parentSpanContext?.spanId).toBe(request.spanId);
  });

  it('a failing job records the error on its span; no context means a new trace, not a crash', async () => {
    await expect(inJobSpan('outbox.cleanup', undefined, {}, async () => Promise.reject(new Error('disk full')))).rejects.toThrow('disk full');
    const [span] = exporter.getFinishedSpans();
    expect(span!.status).toMatchObject({ code: 2, message: 'disk full' });
    expect(span!.parentSpanContext).toBeUndefined();
  });
});
