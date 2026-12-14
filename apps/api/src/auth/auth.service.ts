import { randomBytes, randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { ENV, type Env } from '../config/env';
import { createDemoContent, MAX_SANDBOXES, SANDBOX_EMAIL_DOMAIN, SANDBOX_TTL_MS, SANDBOXES_PER_IP_PER_DAY } from '../demo/demo-content';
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
      return findOrCreateUser(tx, email);
    });
    // Two first sign-ins for the same new address at once: the loser hits the unique email and rolls back
    // (its token claim too), so one retry finds the user the winner just created.
    const user = await claimAndUpsertUser().catch((err) =>
      err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002' ? claimAndUpsertUser() : Promise.reject(err),
    );
    return this.createSession(user.id);
  }

  /**
   * After Google confirmed the address. The same account as the email link for that address; the first sign-in
   * creates it and a personal workspace. Replaces whatever session this browser had (a sandbox, say).
   */
  async googleSession(rawEmail: string, currentToken?: string): Promise<{ sessionToken: string; expiresAt: Date }> {
    const email = rawEmail.toLowerCase();
    // Addresses the app itself uses; nobody should own them on Google, but they must never map to those users.
    if (email === DEMO_EMAIL || email.endsWith(SANDBOX_EMAIL_DOMAIN)) throw new UnauthorizedException('This address cannot sign in');
    const upsert = () => this.prisma.$transaction((tx) => findOrCreateUser(tx, email));
    // Two first sign-ins at once: the loser hits the unique email, and the retry finds the winner's user.
    const user = await upsert().catch((err) =>
      err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002' ? upsert() : Promise.reject(err),
    );
    if (currentToken) await this.destroySession(currentToken);
    return this.createSession(user.id);
  }

  /** Read-only demo access for reviewers: no email needed. */
  async demoSession() {
    const demo = await this.prisma.user.findUnique({ where: { email: DEMO_EMAIL } });
    if (!demo) throw new UnauthorizedException('Demo workspace is not seeded');
    // Anyone can start a demo session, so keep them short-lived (the hourly cleanup deletes expired ones).
    return this.createSession(demo.id, 1);
  }

  /**
   * A personal demo sandbox: a throwaway user owning a fresh copy of the demo (funnels and a running A/B test), so a
   * reviewer can create, edit, start and pause without touching anyone else's demo. Deleted after a day.
   */
  async sandboxSession(ip: string, currentToken?: string): Promise<{ sessionToken: string; expiresAt: Date; workspace: string }> {
    if (currentToken) {
      // Clicked again: back to the sandbox this browser already has, instead of another one.
      const session = await this.prisma.session.findUnique({
        where: { tokenHash: hashToken(currentToken) },
        include: { user: { include: { memberships: { include: { workspace: true } } } } },
      });
      const own = session && session.expiresAt > new Date() && session.user.email.endsWith(SANDBOX_EMAIL_DOMAIN)
        ? session.user.memberships.find((m) => m.workspace.expiresAt && m.workspace.expiresAt > new Date())
        : undefined;
      if (own) return { sessionToken: currentToken, expiresAt: session!.expiresAt, workspace: own.workspace.slug };
      // Any other session is replaced by the sandbox one: end it rather than leave it valid behind the new cookie.
      await this.destroySession(currentToken);
    }
    // Off on a developer's machine, where one IP tries the demo again and again; on in tests and production.
    const quota = this.env.NODE_ENV === 'development' ? { blocked: false } : await this.limiter.consume(`sandbox:${hashToken(ip)}`, SANDBOXES_PER_IP_PER_DAY, 24 * 3600_000);
    if (quota.blocked) throw new ServiceUnavailableException('You have made enough demo workspaces for today. Try the read-only demo.');
    const alive = await this.prisma.workspace.count({ where: { expiresAt: { gt: new Date() } } });
    if (alive >= MAX_SANDBOXES) {
      throw new ServiceUnavailableException('Too many demo workspaces right now. Try again later, or look around the read-only demo.');
    }
    const expiresAt = new Date(Date.now() + SANDBOX_TTL_MS);
    const { user, workspace } = await this.prisma.$transaction(async (tx) => {
      const user = await tx.user.create({ data: { email: `sandbox-${randomUUID()}${SANDBOX_EMAIL_DOMAIN}` } });
      const workspace = await tx.workspace.create({
        data: {
          name: 'Your demo workspace',
          slug: `try-${randomBytes(4).toString('hex')}`,
          expiresAt,
          members: { create: { userId: user.id, role: 'owner' } },
        },
      });
      await createDemoContent(tx, workspace.id);
      return { user, workspace };
    }, { maxWait: 10_000, timeout: 20_000 }); // ~1,600 sample rows: more than the 5 s default on a cold free tier
    // The session ends with the sandbox.
    const sessionToken = newToken();
    await this.prisma.session.create({ data: { tokenHash: hashToken(sessionToken), userId: user.id, expiresAt } });
    return { sessionToken, expiresAt, workspace: workspace.slug };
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
        expiresAt: m.workspace.expiresAt?.toISOString() ?? null,
      })),
    };
  }
}

/** The user for this address; a new one gets a personal workspace. Call inside a transaction. */
async function findOrCreateUser(tx: Prisma.TransactionClient, email: string) {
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
}
