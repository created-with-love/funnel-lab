import 'dotenv/config';
import { NestFactory } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/bootstrap';
import { loadEnv } from '../src/config/env';
import { PrismaService } from '../src/prisma/prisma.service';
import { RedisService } from '../src/redis/redis.module';
import { WorkerModule } from '../src/worker/worker.module';

export const ORIGIN = 'http://localhost:3000';
export const OPS_TOKEN = 'test-ops-token-0123456789abcdef';

export function testEnv(overrides: Record<string, string> = {}) {
  return loadEnv({
    ...process.env,
    NODE_ENV: 'test',
    APP_URL: ORIGIN,
    DATABASE_URL: process.env['TEST_DATABASE_URL'],
    REDIS_URL: process.env['TEST_REDIS_URL'],
    EMBEDDED_WORKER: 'false',
    OUTBOX_POLL_MS: '0', // tests drive the relay by hand
    OPS_TOKEN,
    ...overrides,
  });
}

/** The worker process (outbox relay + BullMQ consumers) against the test database and Redis. */
export async function createTestWorker() {
  const worker = await NestFactory.createApplicationContext(WorkerModule.forRoot(testEnv()), { logger: false });
  await worker.init();
  return worker;
}

export async function createTestApp(overrides: Record<string, string> = {}) {
  const env = testEnv(overrides);
  const moduleRef = await Test.createTestingModule({ imports: [AppModule.forRoot(env)] }).compile();
  const app: INestApplication = configureApp(moduleRef.createNestApplication({ logger: false, rawBody: true }));
  await app.init();
  const prisma = app.get(PrismaService);
  const redis = app.get(RedisService);
  return { app, prisma, redis, http: () => request(app.getHttpServer()) };
}

/** Clean slate for every test: empty tables and an empty Redis database (cache, rate limits, queues). */
export async function resetDb(prisma: PrismaService, redis?: RedisService) {
  await prisma.$executeRawUnsafe(
    'TRUNCATE "Assignment", "Experiment", "DailyFunnelStat", "RollupState", "Subscription", "Customer", "Checkout", "WebhookInbox", "IdempotencyKey", "FakeProviderSession", "FakeProviderSubscription", "Event", "OutboxMessage", "FunnelVersion", "Funnel", "Membership", "Workspace", "Session", "MagicLinkToken", "User" CASCADE',
  );
  await redis?.flushdb();
}

/** Signs in through the real magic link flow and returns the session cookie. */
export async function signIn(http: () => request.Agent, email: string): Promise<string> {
  const link = await http().post('/v1/auth/magic-link').set('Origin', ORIGIN).send({ email }).expect(202);
  const token = new URL(link.body.devLink).searchParams.get('token');
  const res = await http().post('/v1/auth/verify').set('Origin', ORIGIN).send({ token }).expect(204);
  const cookie = res.headers['set-cookie']?.[0];
  if (!cookie) throw new Error('No session cookie');
  return cookie.split(';')[0]!;
}
