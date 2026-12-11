import { randomBytes } from 'node:crypto';
import { Inject, Injectable, Logger, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { ENV, type Env } from '../config/env';
import { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import type { AuthUser } from '../common/http';
import { QueueService } from '../queue/queue.service';
import { RateLimiter } from '../security/rate-limiter';
import { hashToken, newToken } from './tokens';

const MAGIC_LINK_TTL_MS = 15 * 60 * 1000;
/** Per address, on top of the per-IP limit: stops using the form to spam someone's inbox from many IPs. */
const MAGIC_LINKS_PER_EMAIL = 5;
/** Same as the link TTL: while the address is over its limit, the links it already got are still valid. */
const MAGIC_LINK_WINDOW_MS = MAGIC_LINK_TTL_MS;
export const DEMO_EMAIL = 'demo@funnel-lab.dev';

@Injectable()
export class AuthService {
  private readonly logger = new Logger('Auth');

  constructor(
    private readonly prisma: PrismaService,
    private readonly queues: QueueService,
    private readonly limiter: RateLimiter,
    @Inject(ENV) private readonly env: Env,
  ) {}

  /**
   * Creates a single-use sign-in link and queues the email.
   * The answer is the same whether or not the address has an account, so the form cannot be used to find users.
   *
   * Over the per-address limit the request is quietly dropped (`link: null`, still 202) instead of answering 429:
   * anyone can type someone else's address, so a 429 would only tell the real owner "you are locked out" and
   * tell an attacker that the lockout works. The owner already has up to 5 valid links in the inbox, and the
   * limit lifts when the window ends, with no extra block period (ADR-009).
   */
  async requestMagicLink(rawEmail: string): Promise<{ link: string | null }> {
    const email = rawEmail.toLowerCase();
    // The key is a hash: no email addresses end up in Redis.
    const emailHash = hashToken(email);
    const limit = await this.limiter.consume(`magic-link:${emailHash}`, MAGIC_LINKS_PER_EMAIL, MAGIC_LINK_WINDOW_MS, 0);
    if (limit.blocked) {
      this.logger.warn(`Sign-in link not sent: address ${emailHash.slice(0, 8)}… is over its limit for this window`);
      return { link: null };
    }

    const token = newToken();
    await this.prisma.magicLinkToken.create({
      data: { tokenHash: hashToken(token), email, expiresAt: new Date(Date.now() + MAGIC_LINK_TTL_MS) },
    });
    const link = `${this.env.APP_URL}/admin/verify?token=${token}`;
    try {
      // Removed from Redis as soon as it is sent: the job holds a live token.
      await this.queues.add('email.magic-link', { to: email, link }, { removeOnComplete: true, attempts: 5 });
    } catch (err) {
      this.logger.error(`Could not queue the sign-in email: ${(err as Error).message}`);
      throw new ServiceUnavailableException('Could not send the sign-in email. Please try again in a minute.');
    }
    return { link };
  }

  /** Exchanges a magic link token for a session. New users get a personal workspace. */
  async verifyMagicLink(token: string): Promise<{ sessionToken: string; expiresAt: Date }> {
    const tokenHash = hashToken(token);
    const claimAndUpsertUser = () => this.prisma.$transaction(async (tx) => {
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
          // Random, not derived from the email: workspace slugs appear in public funnel URLs.
          slug: `ws-${randomBytes(5).toString('hex')}`,
          members: { create: { userId: created.id, role: 'owner' } },
        },
      });
      return created;
    });
    // Two first sign-ins for the same new address at once: the loser hits the unique email and rolls back
    // (its token claim too), so one retry finds the user the winner just created.
    const user = await claimAndUpsertUser().catch((err) =>
      err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002' ? claimAndUpsertUser() : Promise.reject(err),
    );
    return this.createSession(user.id);
  }

  /** Read-only demo access for reviewers: no email needed. */
  async demoSession() {
    const demo = await this.prisma.user.findUnique({ where: { email: DEMO_EMAIL } });
    if (!demo) throw new UnauthorizedException('Demo workspace is not seeded');
    // Anyone can start a demo session, so keep them short-lived (the hourly cleanup deletes expired ones).
    return this.createSession(demo.id, 1);
  }

  async createSession(userId: string, ttlDays = this.env.SESSION_TTL_DAYS) {
    const sessionToken = newToken();
    const expiresAt = new Date(Date.now() + ttlDays * 24 * 3600 * 1000);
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
