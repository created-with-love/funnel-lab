import 'dotenv/config';
import { startTracing } from './tracing';
startTracing('funnel-lab-worker');
import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { loadEnv } from './config/env';
import { WorkerModule } from './worker/worker.module';

/** Worker process entry point: outbox relay + BullMQ consumers. Scaled independently of the API. */
async function main() {
  const env = loadEnv();
  const app = await NestFactory.createApplicationContext(WorkerModule.forRoot(env));
  app.enableShutdownHooks();
  Logger.log('Worker started', 'Bootstrap');
}

void main();
