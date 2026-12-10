import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';
import { Public } from '../common/http';
import { PrismaService } from '../prisma/prisma.service';

@Public()
@Controller()
export class HealthController {
  constructor(private readonly prisma: PrismaService) {}

  /** Liveness: the process is up. */
  @Get('healthz')
  health() {
    return { status: 'ok' };
  }

  /** Readiness: the process can serve traffic (database reachable). */
  @Get('readyz')
  async ready() {
    try {
      await this.prisma.$queryRaw`SELECT 1`;
      return { status: 'ok' };
    } catch {
      throw new ServiceUnavailableException('Database unavailable');
    }
  }
}
