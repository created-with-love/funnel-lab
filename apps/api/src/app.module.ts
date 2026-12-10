import { DynamicModule, Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { AuthModule } from './auth/auth.module';
import { SessionGuard } from './auth/session.guard';
import { OriginGuard } from './common/origin.guard';
import { ProblemFilter } from './common/problem.filter';
import { ENV, type Env } from './config/env';
import { FunnelsModule } from './funnels/funnels.module';
import { HealthController } from './health/health.controller';
import { PrismaModule } from './prisma/prisma.module';

@Module({})
export class AppModule {
  static forRoot(env: Env): DynamicModule {
    return {
      module: AppModule,
      global: true,
      imports: [
        PrismaModule,
        ThrottlerModule.forRoot({ throttlers: [{ ttl: 60_000, limit: 300 }], skipIf: () => env.NODE_ENV === 'test' }),
        AuthModule,
        FunnelsModule,
      ],
      controllers: [HealthController],
      providers: [
        { provide: ENV, useValue: env },
        // Order matters: rate limit → CSRF origin check → session.
        { provide: APP_GUARD, useClass: ThrottlerGuard },
        { provide: APP_GUARD, useClass: OriginGuard },
        { provide: APP_GUARD, useExisting: SessionGuard },
        { provide: APP_FILTER, useClass: ProblemFilter },
      ],
      exports: [ENV],
    };
  }
}
