'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '@/lib/api';
import { useWorkspace } from '@/lib/queries';

export function AdminHeader({ ws }: { ws: string }) {
  const section = usePathname().includes('/experiments') ? 'experiments' : 'funnels';
  const router = useRouter();
  const queryClient = useQueryClient();
  const { data: me, workspace } = useWorkspace(ws);
  const [error, setError] = useState<string | null>(null);

  async function logout() {
    setError(null);
    try {
      await api('/auth/logout', { method: 'POST' });
    } catch {
      // The session is still valid on the server: say so instead of pretending the user is signed out.
      setError('Could not sign out. Try again.');
      return;
    }
    queryClient.clear();
    router.replace('/admin/login');
  }

  return (
    <header style={{ borderBottom: '1px solid var(--border)', background: 'var(--surface)' }}>
      <div className="container row" style={{ justifyContent: 'space-between', paddingBlock: 12 }}>
        <div className="row">
          <Link href={`/admin/${ws}`} style={{ fontWeight: 700, color: 'var(--text)', textDecoration: 'none' }}>
            Funnel Lab
          </Link>
          {workspace && <span className="muted small">{workspace.name}</span>}
          {workspace?.readOnly && <span className="badge badge-warn">read-only demo</span>}
          {workspace?.expiresAt && (
            <span className="badge badge-warn" title={`Deleted ${new Date(workspace.expiresAt).toLocaleString()}`}>
              demo sandbox · deleted after 24 h
            </span>
          )}
          <nav className="row small" aria-label="Sections" style={{ marginLeft: 12 }}>
            <Link href={`/admin/${ws}`} aria-current={section === 'funnels' ? 'page' : undefined} className={section === 'funnels' ? 'nav-link nav-active' : 'nav-link'}>
              Funnels
            </Link>
            <Link href={`/admin/${ws}/experiments`} aria-current={section === 'experiments' ? 'page' : undefined} className={section === 'experiments' ? 'nav-link nav-active' : 'nav-link'}>
              A/B tests
            </Link>
          </nav>
        </div>
        <div className="row small">
          {/* A sandbox's user is a throwaway address: no point showing it. */}
          <span className="muted">{workspace?.expiresAt ? 'Demo visitor' : me?.email}</span>
          {error && <span className="error" role="alert">{error}</span>}
          <button className="btn" onClick={logout}>Sign out</button>
        </div>
      </div>
    </header>
  );
}
