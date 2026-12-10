'use client';

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useRef, useState } from 'react';
import { api, ApiError } from '@/lib/api';

function Verify() {
  const router = useRouter();
  const params = useSearchParams();
  const [error, setError] = useState<string | null>(null);
  const started = useRef(false);

  useEffect(() => {
    // The token is single use: guard against the double effect run in development.
    if (started.current) return;
    started.current = true;
    const token = params.get('token');
    const next = params.get('next') ?? '/admin';
    if (!token) {
      setError('The link is missing its token.');
      return;
    }
    api('/auth/verify', { method: 'POST', body: { token } })
      .then(() => router.replace(next.startsWith('/admin') ? next : '/admin'))
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Sign-in failed'));
  }, [params, router]);

  return (
    <main className="container" style={{ maxWidth: 440, paddingTop: 80 }}>
      <div className="card stack">
        {error ? (
          <>
            <p className="error" role="alert">{error}</p>
            <Link href="/admin/login">Request a new link</Link>
          </>
        ) : (
          <p>Signing you in…</p>
        )}
      </div>
    </main>
  );
}

export default function VerifyPage() {
  return (
    <Suspense>
      <Verify />
    </Suspense>
  );
}
