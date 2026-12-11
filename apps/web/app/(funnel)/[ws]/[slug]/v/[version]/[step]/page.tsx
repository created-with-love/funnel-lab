import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { FunnelStep } from '@/components/funnel/funnel-step';
import { getFunnelVersion, stepProps } from '@/lib/public-api';

type Params = { params: Promise<{ ws: string; slug: string; version: string; step: string }> };

// Steps of one published version. The version is immutable, so each page is rendered once and then served
// from the cache; a visitor who started on v3 finishes on v3 even if v4 goes live meanwhile.
// A publish clears these pages by tag (see lib/public-api.ts); the daily expiry is only a safety net for a 404
// cached before its version existed, if a revalidation call was ever lost.
export const revalidate = 86400;
export const generateStaticParams = async () => [];

async function load(params: Params['params']) {
  const { ws, slug, version, step } = await params;
  if (!/^[1-9]\d{0,8}$/.test(version)) notFound();
  return { funnel: await getFunnelVersion(ws, slug, Number(version)), step };
}

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const { funnel, step } = await load(params);
  const title = funnel.config.steps.find((s) => s.id === step)?.title ?? 'Funnel';
  return { title: { absolute: title }, robots: { index: false } };
}

export default async function FunnelStepPage({ params }: Params) {
  const { funnel, step } = await load(params);
  return <FunnelStep {...stepProps(funnel, step)} />;
}
