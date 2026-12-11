import Link from 'next/link';

export default function Home() {
  return (
    <main className="container stack" style={{ maxWidth: 720, paddingTop: 80 }}>
      <span className="badge">Work in progress · week 2</span>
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
    </main>
  );
}
