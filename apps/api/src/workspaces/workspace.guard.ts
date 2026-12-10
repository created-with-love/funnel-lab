import { CanActivate, ExecutionContext, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { SAFE_METHODS, type AppRequest } from '../common/http';

/**
 * Resolves `:ws` (workspace slug) for the signed-in user and enforces access:
 * - not a member → 404, so the API does not reveal which workspaces exist (no IDOR, no enumeration);
 * - viewer or read-only workspace → only safe methods.
 * Every query below this guard must filter by `req.workspace.id`.
 */
@Injectable()
export class WorkspaceGuard implements CanActivate {
  constructor(private readonly prisma: PrismaService) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<AppRequest>();
    const slug = req.params['ws'];
    if (!req.user || typeof slug !== 'string') throw new NotFoundException('Workspace not found');

    const membership = await this.prisma.membership.findFirst({
      where: { userId: req.user.id, workspace: { slug } },
      include: { workspace: true },
    });
    if (!membership) throw new NotFoundException('Workspace not found');

    const { workspace, role } = membership;
    if (!SAFE_METHODS.has(req.method)) {
      if (workspace.readOnly) throw new ForbiddenException('This is a read-only demo workspace');
      if (role !== 'owner') throw new ForbiddenException('Only owners can change this workspace');
    }
    req.workspace = { id: workspace.id, slug: workspace.slug, role, readOnly: workspace.readOnly };
    return true;
  }
}
