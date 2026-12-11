import type { Metadata } from 'next';
import { FunnelStep } from '@/components/funnel/funnel-step';
import { getLiveFunnel, stepProps } from '@/lib/public-api';

type Params = { params: Promise<{ ws: string; slug: string }> };

// Entry from ads: the first step of the live version, rendered on the server. Cached (ISR) for up to 60 s,
// and dropped right away when the worker reports a publish (revalidateTag via the outbox job).
export const revalidate = 60;
export const generateStaticParams = async () => [];

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const { ws, slug } = await params;
  const funnel = await getLiveFunnel(ws, slug);
  return { title: { absolute: funnel.config.steps[0]!.title }, robots: { index: false } };
}

export default async function FunnelEntry({ params }: Params) {
  const { ws, slug } = await params;
  const funnel = await getLiveFunnel(ws, slug);
  return <FunnelStep {...stepProps(funnel, funnel.config.steps[0]!.id)} />;
}
