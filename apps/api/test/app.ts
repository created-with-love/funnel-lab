import 'dotenv/config';
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/bootstrap';
import { loadEnv } from '../src/config/env';
import { PrismaService } from '../src/prisma/prisma.service';

export const ORIGIN = 'http://localhost:3000';

export async function createTestApp() {
  const env = loadEnv({ ...process.env, NODE_ENV: 'test', APP_URL: ORIGIN, DATABASE_URL: process.env['TEST_DATABASE_URL'] });
  const moduleRef = await Test.createTestingModule({ imports: [AppModule.forRoot(env)] }).compile();
  const app: INestApplication = configureApp(moduleRef.createNestApplication({ logger: false }));
  await app.init();
  const prisma = app.get(PrismaService);
  return { app, prisma, http: () => request(app.getHttpServer()) };
}

export async function resetDb(prisma: PrismaService) {
  await prisma.$executeRawUnsafe(
    'TRUNCATE "FunnelVersion", "Funnel", "Membership", "Workspace", "Session", "MagicLinkToken", "User" CASCADE',
  );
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
