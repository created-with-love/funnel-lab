import type { INestApplication } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';
import type { NextFunction, Request, Response } from 'express';
import helmet from 'helmet';
import { ENV, type Env } from './config/env';

/** Shared between main.ts and tests, so tests run the same middleware stack as production. */
export function configureApp(app: INestApplication) {
  const env = app.get<Env>(ENV);
  const express = app as NestExpressApplication;
  // Security headers (nosniff, frame-ancestors, HSTS in prod…). Mostly defence in depth for a JSON API.
  express.use(helmet({ hsts: env.NODE_ENV === 'production' }));
  // Rate limits key on the client IP. Behind N proxies (CDN → Next.js → API) trust exactly N hops of
  // X-Forwarded-For; trusting more would let a client spoof its IP and dodge the limits.
  express.set('trust proxy', env.TRUST_PROXY_HOPS);
  // Funnel configs are the biggest bodies; anything above this is a mistake or an attack.
  // The app is created with `rawBody: true`: webhook signatures are computed over the exact bytes the provider sent.
  express.useBodyParser('json', { limit: '256kb' });
  express.disable('x-powered-by');
  // Admin responses are per user: no shared cache (CDN, corporate proxy) may store them or serve them to
  // someone else. Public funnel reads opt back in to caching in their controller.
  express.use((_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Vary', 'Cookie');
    next();
  });
  app.use(cookieParser());
  app.setGlobalPrefix('v1', { exclude: ['healthz', 'readyz'] });
  app.enableShutdownHooks();
  return app;
}
