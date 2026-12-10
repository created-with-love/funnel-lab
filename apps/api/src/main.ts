import 'dotenv/config';
import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { configureApp } from './bootstrap';
import { loadEnv } from './config/env';

async function main() {
  const env = loadEnv();
  const app = configureApp(await NestFactory.create(AppModule.forRoot(env)));
  await app.listen(env.PORT);
  Logger.log(`API on http://localhost:${env.PORT}`, 'Bootstrap');
}

void main();
