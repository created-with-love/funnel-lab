import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';
import { Public } from '../common/http';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.module';

@Public()
@Controller()
export class HealthController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
  ) {}

  /** Liveness: the process is up. */
  @Get('healthz')
  health() {
    return { status: 'ok' };
  }

  /**
   * Readiness. Only Postgres is a hard dependency: without Redis the API still serves
   * (cache and rate limits fail open), so a Redis outage reports "degraded" instead of
   * pulling every instance out of the load balancer at once.
   */
  @Get('readyz')
  async ready() {
    const [db, redis] = await Promise.all([
      this.prisma.$queryRaw`SELECT 1`.then(() => true, () => false),
      this.redis.isHealthy(),
    ]);
    if (!db) throw new ServiceUnavailableException('Database unavailable');
    return { status: redis ? 'ok' : 'degraded', checks: { database: 'ok', redis: redis ? 'ok' : 'down' } };
  }
}
