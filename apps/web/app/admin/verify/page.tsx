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
    // Only our own admin pages: "/adminfoo" or "//evil.example" fall back to the default.
    const target = next === '/admin' || next.startsWith('/admin/') ? next : '/admin';
    api('/auth/verify', { method: 'POST', body: { token } })
      .then(() => router.replace(target))
      .catch((err) => {
        // 422 (malformed token) and 401 (used or expired) mean the same thing to the person holding the link.
        const badLink = err instanceof ApiError && (err.status === 401 || err.status === 422);
        setError(badLink ? 'This sign-in link is invalid or expired.' : err instanceof ApiError ? err.message : 'Sign-in failed');
      });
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
