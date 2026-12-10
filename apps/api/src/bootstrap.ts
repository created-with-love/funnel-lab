import type { INestApplication } from '@nestjs/common';
import cookieParser from 'cookie-parser';

/** Shared between main.ts and tests, so tests run the same middleware stack as production. */
export function configureApp(app: INestApplication) {
  app.use(cookieParser());
  app.setGlobalPrefix('v1', { exclude: ['healthz', 'readyz'] });
  app.enableShutdownHooks();
  return app;
}
