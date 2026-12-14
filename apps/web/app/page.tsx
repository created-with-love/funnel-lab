import Link from 'next/link';

export default function Home() {
  return (
    <main className="container stack" style={{ maxWidth: 720, paddingTop: 80 }}>
      <span className="badge">Demo</span>
      <h1 style={{ fontSize: '2.4rem' }}>Funnel Lab</h1>
      <p className="muted" style={{ fontSize: '1.15rem' }}>
        Build subscription quiz funnels, take payments in a sandbox and run A/B tests with honest statistics.
        A full-stack portfolio project: Next.js, NestJS, PostgreSQL.
      </p>
      <div className="row">
        <Link className="btn btn-primary" href="/demo/fitness-quiz">
          Try the demo funnel
        </Link>
        <Link className="btn" href="/admin/login">
          Open the admin
        </Link>
        <a className="btn" href="https://github.com/created-with-love/funnel-lab">
          Source code
        </a>
      </div>
      <p className="muted small" style={{ marginTop: 32 }}>
        This is a demo product, built independently as a personal portfolio project. It is not affiliated with, endorsed by or based on any employer&apos;s or client&apos;s code, data, designs or products. All content and numbers are fictional sample data, and no real payments are taken.
      </p>
      <p className="muted small">
        <Link href="/privacy">Privacy policy</Link> · <Link href="/terms">Terms of service</Link>
      </p>
    </main>
  );
}
