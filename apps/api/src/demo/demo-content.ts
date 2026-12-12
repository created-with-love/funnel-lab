import { fitnessQuizTemplate, shortFitnessQuizTemplate, type FunnelDraft } from '@funnel-lab/contracts';
import type { Prisma, PrismaClient } from '../generated/prisma/client';

/** Throwaway users of demo sandboxes: never real addresses, so nothing is ever emailed to them. */
export const SANDBOX_EMAIL_DOMAIN = '@sandbox.funnel-lab.dev';
/** A sandbox lives this long, then the hourly cleanup deletes it with everything in it. */
export const SANDBOX_TTL_MS = 24 * 3600_000;
/** Upper bound on sandboxes alive at once: each is a handful of rows, but a script could ask for thousands. */
export const MAX_SANDBOXES = 500;
/** Per IP per day, on top of the per-minute throttle: one client cannot use up the shared cap. */
export const SANDBOXES_PER_IP_PER_DAY = 5;

type Db = PrismaClient | Prisma.TransactionClient;

/**
 * The demo's content: the fitness quiz, its short challenger, and a running A/B test between them. Used by the seed
 * (the shared read-only demo) and by every personal sandbox. Idempotent: what exists is kept.
 */
export async function createDemoContent(db: Db, workspaceId: string) {
  const funnel = async (slug: string, name: string, config: FunnelDraft) =>
    (await db.funnel.findUnique({ where: { workspaceId_slug: { workspaceId, slug } } })) ??
    db.funnel.create({
      data: {
        workspaceId,
        name,
        slug,
        draft: config,
        publishedVersion: 1,
        publishedRevision: 0,
        versions: { create: { version: 1, config } },
      },
    });
  const full = await funnel('fitness-quiz', 'Fitness quiz', fitnessQuizTemplate);
  const short = await funnel('fitness-quiz-short', 'Fitness quiz — short', shortFitnessQuizTemplate);
  // Half of the visitors get the short quiz after the first step.
  if ((await db.experiment.count({ where: { funnelId: full.id } })) === 0) {
    await db.experiment.create({
      data: {
        funnelId: full.id,
        name: 'Short quiz vs full quiz',
        status: 'running',
        startedAt: new Date(),
        traffic: 100,
        variants: [
          { key: 'A', funnelId: full.id, weight: 50 },
          { key: 'B', funnelId: short.id, weight: 50 },
        ],
        conditions: [],
        mde: 0.2,
      },
    });
  }
}
