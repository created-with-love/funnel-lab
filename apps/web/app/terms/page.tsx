import type { Metadata } from 'next';
import Link from 'next/link';

export const metadata: Metadata = { title: 'Terms of service · Funnel Lab' };

export default function Terms() {
  return (
    <main className="container stack" style={{ maxWidth: 720, paddingTop: 64, paddingBottom: 64 }}>
      <Link href="/" className="muted small">← Funnel Lab</Link>
      <h1>Terms of service</h1>
      <p className="muted small">Last updated: 14 December 2026</p>
      <ul>
        <li>
          Funnel Lab is a demo product, built independently as a personal portfolio project. It is not affiliated with,
          endorsed by or based on any employer&apos;s or client&apos;s code, data, designs or products.
        </li>
        <li>It is provided as is, free of charge, with no guarantee of availability, and data may be reset at any time.</li>
        <li>All content and numbers in the demo are fictional sample data. No real payments are taken; do not enter real card details.</li>
        <li>
          Do not use it to collect other people&apos;s personal data, publish misleading offers, or attack or overload the
          service. Accounts or workspaces that do may be removed.
        </li>
        <li>
          How data is handled: see the <Link href="/privacy">privacy policy</Link>.
        </li>
      </ul>
    </main>
  );
}
