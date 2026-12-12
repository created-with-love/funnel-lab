import { timingSafeEqual } from 'node:crypto';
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
  // Only the web app may call the API (it adds the shared secret); X-Forwarded-For is then known to come from it.
  // Health checks (the platform's) and webhooks (signed by the provider, sent straight here) are the exceptions.
  if (env.EDGE_PROXY_SECRET) {
    const expected = Buffer.from(env.EDGE_PROXY_SECRET);
    express.use((req: Request, res: Response, next: NextFunction) => {
      if (/^\/(healthz|readyz)$/.test(req.path) || req.path.startsWith('/v1/webhooks/')) return next();
      const given = Buffer.from(String(req.headers['x-edge-proxy-secret'] ?? ''));
      if (given.length === expected.length && timingSafeEqual(given, expected)) return next();
      res.status(403).type('application/problem+json').json({
        type: 'https://funnel-lab.dev/problems/403',
        title: 'Forbidden',
        status: 403,
        detail: 'Use the web app; the API is not called directly',
      });
    });
  }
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
