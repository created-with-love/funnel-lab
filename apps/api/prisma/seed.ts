import 'dotenv/config';
import { PrismaPg } from '@prisma/adapter-pg';
import { fitnessQuizTemplate, shortFitnessQuizTemplate } from '@funnel-lab/contracts';
import { PrismaClient } from '../src/generated/prisma/client';

/** Idempotent: safe to run on every deploy. Creates the read-only demo workspace reviewers sign into. */
async function seed() {
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env['DATABASE_URL']! }) });
  try {
    const user = await prisma.user.upsert({ where: { email: 'demo@funnel-lab.dev' }, update: {}, create: { email: 'demo@funnel-lab.dev' } });
    const workspace = await prisma.workspace.upsert({
      where: { slug: 'demo' },
      update: { readOnly: true },
      create: { name: 'Demo workspace', slug: 'demo', readOnly: true },
    });
    await prisma.membership.upsert({
      where: { userId_workspaceId: { userId: user.id, workspaceId: workspace.id } },
      update: { role: 'viewer' },
      create: { userId: user.id, workspaceId: workspace.id, role: 'viewer' },
    });
    const funnel = async (slug: string, name: string, config: typeof fitnessQuizTemplate) =>
      (await prisma.funnel.findUnique({ where: { workspaceId_slug: { workspaceId: workspace.id, slug } } })) ??
      prisma.funnel.create({
        data: {
          workspaceId: workspace.id,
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
    // One running test, so reviewers can walk into it: half of the visitors get the short quiz after the first step.
    if ((await prisma.experiment.count({ where: { funnelId: full.id } })) === 0) {
      await prisma.experiment.create({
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
    console.log('Seeded demo workspace');
  } finally {
    await prisma.$disconnect();
  }
}

void seed();
