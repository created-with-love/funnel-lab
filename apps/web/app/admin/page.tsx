'use client';

import { useRouter } from 'next/navigation';
import { useEffect } from 'react';
import { useMe } from '@/lib/queries';

/** /admin → the first workspace of the signed-in user. */
export default function AdminIndex() {
  const router = useRouter();
  const { data, error } = useMe();

  useEffect(() => {
    const first = data?.workspaces[0];
    if (first) router.replace(`/admin/${first.slug}`);
  }, [data, router]);

  if (error) return <main className="container"><p className="error">{error.message}</p></main>;
  if (data && data.workspaces.length === 0) return <main className="container"><p>You are not a member of any workspace yet.</p></main>;
  return <main className="container"><p className="muted">Loading…</p></main>;
}
