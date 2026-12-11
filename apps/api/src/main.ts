import 'dotenv/config';
import { startTracing } from './tracing';
startTracing('funnel-lab-api');
import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { configureApp } from './bootstrap';
import { loadEnv } from './config/env';
import { WorkerModule } from './worker/worker.module';

async function main() {
  const env = loadEnv();
  const app = configureApp(await NestFactory.create(AppModule.forRoot(env), { rawBody: true }));
  await app.listen(env.PORT);
  Logger.log(`API on http://localhost:${env.PORT}`, 'Bootstrap');

  // Dev only: one `pnpm dev` runs both. In production the worker is its own process (main.worker.ts).
  if (env.EMBEDDED_WORKER) {
    const worker = await NestFactory.createApplicationContext(WorkerModule.forRoot(env));
    worker.enableShutdownHooks();
    Logger.log('Embedded worker started', 'Bootstrap');
  }
}

void main();
