import { DynamicModule, Module } from '@nestjs/common';
import { AnalyticsModule } from '../analytics/analytics.module';
import { CacheModule } from '../cache/cache.module';
import { ENV, type Env } from '../config/env';
import { EmailSender, LogEmailSender } from '../email/email.sender';
import { OutboxModule } from '../outbox/outbox.module';
import { PaymentsModule } from '../payments/payments.module';
import { PrismaModule } from '../prisma/prisma.module';
import { PublicFunnelsModule } from '../public/public-funnels.module';
import { QueueModule } from '../queue/queue.module';
import { RedisModule } from '../redis/redis.module';
import { JobHandlers } from './job-handlers';
import { OutboxRelay } from './outbox.relay';
import { WebRevalidator } from './web-revalidator';
import { WorkerHost } from './worker.host';

/** The worker process: no HTTP, same modules and database as the API (one codebase, two entry points). */
@Module({})
export class WorkerModule {
  static forRoot(env: Env): DynamicModule {
    return {
      module: WorkerModule,
      global: true,
      imports: [PrismaModule, RedisModule, CacheModule, QueueModule, OutboxModule, PublicFunnelsModule, PaymentsModule, AnalyticsModule],
      providers: [
        { provide: ENV, useValue: env },
        { provide: EmailSender, useClass: LogEmailSender },
        OutboxRelay,
        JobHandlers,
        WorkerHost,
        WebRevalidator,
      ],
      exports: [ENV, OutboxRelay],
    };
  }
}
