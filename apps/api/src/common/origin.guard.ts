import { CanActivate, ExecutionContext, ForbiddenException, Inject, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ENV, type Env } from '../config/env';
import { SAFE_METHODS, SKIP_ORIGIN_CHECK, type AppRequest } from './http';

/**
 * CSRF protection for cookie sessions (ADR-007).
 * The session cookie is SameSite=Lax, and on top of that every state-changing request
 * must come from our own web origin. Browsers always send Origin on cross-site POST/PATCH/DELETE.
 */
@Injectable()
export class OriginGuard implements CanActivate {
  private readonly allowed: string;

  constructor(
    @Inject(ENV) env: Env,
    private readonly reflector: Reflector,
  ) {
    this.allowed = new URL(env.APP_URL).origin;
  }

  canActivate(ctx: ExecutionContext): boolean {
    const req = ctx.switchToHttp().getRequest<AppRequest>();
    if (SAFE_METHODS.has(req.method)) return true;
    if (this.reflector.getAllAndOverride<boolean>(SKIP_ORIGIN_CHECK, [ctx.getHandler(), ctx.getClass()])) return true;
    if (req.headers.origin !== this.allowed) throw new ForbiddenException('Cross-origin request rejected');
    return true;
  }
}
