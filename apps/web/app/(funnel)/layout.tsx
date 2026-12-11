import type { ReactNode } from 'react';
import { ConsentBanner } from '@/components/funnel/consent-banner';

/** Public funnels: no admin providers (no TanStack Query) in this bundle, only the consent banner. */
export default function FunnelLayout({ children }: { children: ReactNode }) {
  return (
    <>
      {children}
      <ConsentBanner />
    </>
  );
}
