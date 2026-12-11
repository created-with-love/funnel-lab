import { CanActivate, ExecutionContext, Inject, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { createHash, timingSafeEqual } from 'node:crypto';
import { ENV, type Env } from '../config/env';
import type { AppRequest } from './http';

const digest = (value: string) => createHash('sha256').update(value).digest();

/**
 * Operator endpoints: `Authorization: Bearer $OPS_TOKEN`. Without OPS_TOKEN configured they do not exist (404).
 * The data behind them is global (every tenant), so a workspace session is not enough.
 */
@Injectable()
export class OpsTokenGuard implements CanActivate {
  private readonly token?: Buffer;

  constructor(@Inject(ENV) env: Env) {
    this.token = env.OPS_TOKEN ? digest(env.OPS_TOKEN) : undefined;
  }

  canActivate(ctx: ExecutionContext): boolean {
    if (!this.token) throw new NotFoundException();
    const header = ctx.switchToHttp().getRequest<AppRequest>().headers.authorization;
    const given = header?.startsWith('Bearer ') ? header.slice(7) : '';
    // Hashing first gives equal lengths, so the comparison is constant-time even for a wrong-length token.
    if (!timingSafeEqual(digest(given), this.token)) throw new UnauthorizedException('Ops token required');
    return true;
  }
}
