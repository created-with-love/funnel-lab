import type { Metadata } from 'next';
import { Suspense } from 'react';
import { ThankYou } from './thank-you';

export const metadata: Metadata = { title: 'Thank you', robots: { index: false } };

/** Where the payment provider sends the visitor back. Static shell; the checkout id comes from the query string. */
export default function ThanksPage() {
  return (
    <Suspense>
      <ThankYou />
    </Suspense>
  );
}
