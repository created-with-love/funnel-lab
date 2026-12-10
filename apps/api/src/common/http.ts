import { createParamDecorator, ExecutionContext, SetMetadata } from '@nestjs/common';
import type { Request } from 'express';
import type { Role } from '../generated/prisma/client';

export interface AuthUser {
  id: string;
  email: string;
}

export interface WorkspaceContext {
  id: string;
  slug: string;
  role: Role;
  readOnly: boolean;
}

export type AppRequest = Request & { user?: AuthUser; workspace?: WorkspaceContext };

export const SESSION_COOKIE = 'fl_session';
export const IS_PUBLIC = 'isPublic';

/** Skips the session guard (health checks, sign-in, public funnel endpoints). */
export const Public = () => SetMetadata(IS_PUBLIC, true);

export const CurrentUser = createParamDecorator((_: unknown, ctx: ExecutionContext) => ctx.switchToHttp().getRequest<AppRequest>().user!);
export const CurrentWorkspace = createParamDecorator(
  (_: unknown, ctx: ExecutionContext) => ctx.switchToHttp().getRequest<AppRequest>().workspace!,
);

export const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
