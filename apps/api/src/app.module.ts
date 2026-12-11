import { DynamicModule, Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { AuthModule } from './auth/auth.module';
import { SessionGuard } from './auth/session.guard';
import { CacheModule } from './cache/cache.module';
import { OriginGuard } from './common/origin.guard';
import { ProblemFilter } from './common/problem.filter';
import { ENV, type Env } from './config/env';
import { EmailSender, LogEmailSender } from './email/email.sender';
import { EventsModule } from './events/events.module';
import { ExperimentsModule } from './experiments/experiments.module';
import { FunnelsModule } from './funnels/funnels.module';
import { HealthController } from './health/health.controller';
import { OpsController } from './health/ops.controller';
import { OutboxModule } from './outbox/outbox.module';
import { FakeProviderController } from './payments/fake/fake-provider.controller';
import { PaymentsController } from './payments/payments.controller';
import { PaymentsModule } from './payments/payments.module';
import { PrismaModule } from './prisma/prisma.module';
import { PublicFunnelsController } from './public/public-funnels.controller';
import { PublicFunnelsModule } from './public/public-funnels.module';
import { QueueModule } from './queue/queue.module';
import { RedisModule } from './redis/redis.module';
import { RateLimiter } from './security/rate-limiter';
import { SecurityModule } from './security/security.module';

@Module({})
export class AppModule {
  static forRoot(env: Env): DynamicModule {
    return {
      module: AppModule,
      global: true,
      imports: [
        PrismaModule,
        RedisModule,
        CacheModule,
        QueueModule,
        OutboxModule,
        SecurityModule,
        // Counters live in Redis (RateLimiter implements ThrottlerStorage), so limits hold across instances.
        ThrottlerModule.forRootAsync({
          imports: [SecurityModule],
          inject: [RateLimiter],
          useFactory: (storage: RateLimiter) => ({
            throttlers: [{ ttl: 60_000, limit: 300 }],
            storage,
            skipIf: () => env.NODE_ENV === 'test',
          }),
        }),
        AuthModule,
        FunnelsModule,
        EventsModule,
        PublicFunnelsModule,
        PaymentsModule,
        ExperimentsModule,
      ],
      controllers: [HealthController, OpsController, PublicFunnelsController, PaymentsController, FakeProviderController],
      providers: [
        { provide: ENV, useValue: env },
        { provide: EmailSender, useClass: LogEmailSender },
        // Order matters: rate limit → CSRF origin check → session.
        { provide: APP_GUARD, useClass: ThrottlerGuard },
        { provide: APP_GUARD, useClass: OriginGuard },
        { provide: APP_GUARD, useExisting: SessionGuard },
        { provide: APP_FILTER, useClass: ProblemFilter },
      ],
      exports: [ENV, EmailSender],
    };
  }
}
