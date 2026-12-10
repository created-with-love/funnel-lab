import 'dotenv/config';
import { PrismaPg } from '@prisma/adapter-pg';
import { fitnessQuizTemplate } from '@funnel-lab/contracts';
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
    const existing = await prisma.funnel.findUnique({ where: { workspaceId_slug: { workspaceId: workspace.id, slug: 'fitness-quiz' } } });
    if (!existing) {
      await prisma.funnel.create({
        data: {
          workspaceId: workspace.id,
          name: 'Fitness quiz',
          slug: 'fitness-quiz',
          draft: fitnessQuizTemplate,
          publishedVersion: 1,
          publishedRevision: 0,
          versions: { create: { version: 1, config: fitnessQuizTemplate } },
        },
      });
    }
    console.log('Seeded demo workspace');
  } finally {
    await prisma.$disconnect();
  }
}

void seed();
