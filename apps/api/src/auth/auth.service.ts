import { Inject, Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import { ENV, type Env } from '../config/env';
import { PrismaService } from '../prisma/prisma.service';
import type { AuthUser } from '../common/http';
import { hashToken, newToken } from './tokens';

const MAGIC_LINK_TTL_MS = 15 * 60 * 1000;
export const DEMO_EMAIL = 'demo@funnel-lab.dev';

@Injectable()
export class AuthService {
  private readonly logger = new Logger('Auth');

  constructor(
    private readonly prisma: PrismaService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  /** Creates a single-use sign-in link. Email delivery is not wired yet, so outside production the link is logged and returned. */
  async requestMagicLink(email: string): Promise<{ link: string }> {
    const token = newToken();
    await this.prisma.magicLinkToken.create({
      data: { tokenHash: hashToken(token), email: email.toLowerCase(), expiresAt: new Date(Date.now() + MAGIC_LINK_TTL_MS) },
    });
    const link = `${this.env.APP_URL}/admin/verify?token=${token}`;
    if (this.env.NODE_ENV !== 'production') this.logger.log(`Magic link for ${email}: ${link}`);
    return { link };
  }

  /** Exchanges a magic link token for a session. New users get a personal workspace. */
  async verifyMagicLink(token: string): Promise<{ sessionToken: string; expiresAt: Date }> {
    const tokenHash = hashToken(token);
    const user = await this.prisma.$transaction(async (tx) => {
      // updateMany with usedAt: null makes the "use once" check atomic: two parallel clicks cannot both win.
      const claimed = await tx.magicLinkToken.updateMany({
        where: { tokenHash, usedAt: null, expiresAt: { gt: new Date() } },
        data: { usedAt: new Date() },
      });
      if (claimed.count !== 1) throw new UnauthorizedException('This sign-in link is invalid or expired');
      const { email } = await tx.magicLinkToken.findUniqueOrThrow({ where: { tokenHash } });

      const existing = await tx.user.findUnique({ where: { email } });
      if (existing) return existing;
      const created = await tx.user.create({ data: { email } });
      const local = email.split('@')[0]!.replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 30) || 'workspace';
      await tx.workspace.create({
        data: {
          name: `${local}'s workspace`,
          slug: `${local}-${created.id.slice(0, 6)}`,
          members: { create: { userId: created.id, role: 'owner' } },
        },
      });
      return created;
    });
    return this.createSession(user.id);
  }

  /** Read-only demo access for reviewers: no email needed. */
  async demoSession() {
    const demo = await this.prisma.user.findUnique({ where: { email: DEMO_EMAIL } });
    if (!demo) throw new UnauthorizedException('Demo workspace is not seeded');
    return this.createSession(demo.id);
  }

  async createSession(userId: string) {
    const sessionToken = newToken();
    const expiresAt = new Date(Date.now() + this.env.SESSION_TTL_DAYS * 24 * 3600 * 1000);
    await this.prisma.session.create({ data: { tokenHash: hashToken(sessionToken), userId, expiresAt } });
    return { sessionToken, expiresAt };
  }

  async userForSession(sessionToken: string): Promise<AuthUser | null> {
    const session = await this.prisma.session.findUnique({
      where: { tokenHash: hashToken(sessionToken) },
      include: { user: { select: { id: true, email: true } } },
    });
    if (!session || session.expiresAt <= new Date()) return null;
    return session.user;
  }

  async destroySession(sessionToken: string) {
    await this.prisma.session.deleteMany({ where: { tokenHash: hashToken(sessionToken) } });
  }

  async me(userId: string) {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      include: { memberships: { include: { workspace: true }, orderBy: { workspace: { createdAt: 'asc' } } } },
    });
    return {
      id: user.id,
      email: user.email,
      workspaces: user.memberships.map((m) => ({
        id: m.workspace.id,
        name: m.workspace.name,
        slug: m.workspace.slug,
        role: m.role,
        readOnly: m.workspace.readOnly,
      })),
    };
  }
}
