import type { FakeSessionView } from '@funnel-lab/contracts';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { edgeHeaders } from '@/lib/edge-secret';
import { FakeCheckout } from './fake-checkout';

const API_URL = process.env['API_URL'] ?? 'http://localhost:4000';

export const metadata: Metadata = { title: 'Test checkout', robots: { index: false } };

/**
 * FakeProvider's hosted checkout page. In production this is Paddle's or Stripe's page on their domain;
 * here it is ours, clearly labelled, with test cards instead of a card form (ADR-004).
 */
export default async function FakeCheckoutPage({ params }: { params: Promise<{ session: string }> }) {
  const { session } = await params;
  if (!/^fps_[0-9a-f]{24}$/.test(session)) notFound();
  const res = await fetch(`${API_URL}/v1/fake-provider/sessions/${session}`, { cache: 'no-store', headers: edgeHeaders() });
  if (res.status === 404) notFound();
  if (!res.ok) throw new Error(`Provider answered ${res.status}`);
  return <FakeCheckout session={(await res.json()) as FakeSessionView} />;
}
