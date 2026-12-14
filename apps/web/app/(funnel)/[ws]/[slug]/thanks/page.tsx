import type { Metadata } from 'next';
import { Suspense } from 'react';
import { tryGetLiveFunnel } from '@/lib/public-api';
import { DEFAULT_THANK_YOU } from '@funnel-lab/contracts';
import { ThankYou, type ThanksFunnel } from './thank-you';

/** Before the API answers (or without it): the default look and copy. */
const NO_FUNNEL: ThanksFunnel = { theme: null, plans: {}, copy: DEFAULT_THANK_YOU };

export const metadata: Metadata = { title: 'Thank you', robots: { index: false } };

/** Dark or white text on the funnel's colour, so any theme stays readable (WCAG relative luminance). */
function textOn(hex: string) {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  const lum = 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
  return (1.05) / (lum + 0.05) >= (lum + 0.05) / 0.05 ? '#ffffff' : '#16161d';
}

async function Themed({ ws, slug }: { ws: string; slug: string }) {
  const live = await tryGetLiveFunnel(ws, slug);
  if (!live) return <ThankYou funnel={NO_FUNNEL} />;
  const paywall = live.config.steps.find((s) => s.type === 'paywall');
  const funnel: ThanksFunnel = {
    theme: { ...live.config.theme, onPrimary: textOn(live.config.theme.primary) },
    plans: paywall?.type === 'paywall' ? Object.fromEntries(paywall.plans.map((p) => [p.id, p.title])) : {},
    prices:
      paywall?.type === 'paywall'
        ? Object.fromEntries(paywall.plans.map((p) => [p.id, new Intl.NumberFormat('en-US', { style: 'currency', currency: p.currency }).format(p.priceCents / 100)]))
        : {},
    copy: live.config.thankYou ?? DEFAULT_THANK_YOU,
  };
  return <ThankYou funnel={funnel} />;
}

/**
 * Where the payment provider sends the visitor back. The page shows "Confirming…" at once in the default look; the
 * funnel's theme and plan names follow when the API answers (best effort, ≤ 3 s), so a sleeping API delays nothing.
 */
export default async function ThanksPage({ params }: { params: Promise<{ ws: string; slug: string }> }) {
  const { ws, slug } = await params;
  return (
    <Suspense fallback={<ThankYou funnel={NO_FUNNEL} />}>
      <Themed ws={ws} slug={slug} />
    </Suspense>
  );
}
