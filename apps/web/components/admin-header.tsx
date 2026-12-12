'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';
import { useWorkspace } from '@/lib/queries';
import { confirmLeave } from '@/lib/use-unsaved-changes';

/** Throwaway users of demo sandboxes (the API's SANDBOX_EMAIL_DOMAIN). */
const SANDBOX_EMAIL_DOMAIN = '@sandbox.funnel-lab.dev';

/** `wide`: for pages whose content uses a wider container (the funnel editor), so the header lines up with it. */
export function AdminHeader({ ws, wide = false }: { ws: string; wide?: boolean }) {
  const width = wide ? { maxWidth: 1480 } : undefined;
  const section = usePathname().includes('/experiments') ? 'experiments' : 'funnels';
  const router = useRouter();
  const queryClient = useQueryClient();
  const { data: me, workspace } = useWorkspace(ws);
  const [error, setError] = useState<string | null>(null);

  const [copying, setCopying] = useState(false);
  const sectionOf = (slug: string) => (section === 'experiments' ? `/admin/${slug}/experiments` : `/admin/${slug}`); // ids differ between copies
  /** From the shared demo to a personal copy of it with full rights, on the same section. */
  async function makeCopy() {
    setError(null);
    setCopying(true);
    try {
      const { workspace: copy } = await api<{ workspace: string }>('/auth/sandbox', { method: 'POST' });
      queryClient.clear();
      router.replace(sectionOf(copy));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not make a copy');
      setCopying(false);
    }
  }

  // Visitors never stay in the shared read-only demo (/admin/demo is the link we hand out): they are taken to their own
  // copy, made now or the one they already have. Signed-in users of real workspaces are left alone.
  const redirected = useRef(false);
  useEffect(() => {
    if (redirected.current || !me || ws !== 'demo') return;
    const own = me.workspaces.find((w) => w.expiresAt && new Date(w.expiresAt) > new Date());
    if (own) {
      redirected.current = true;
      router.replace(sectionOf(own.slug));
    } else if (workspace?.readOnly) {
      redirected.current = true;
      void makeCopy();
    }
  });

  async function logout() {
    if (!confirmLeave()) return;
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
      <div className="container row" style={{ ...width, justifyContent: 'space-between', paddingBlock: 12 }}>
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
          {/* A sandbox's user is a throwaway address: no point showing it, on any workspace's page (the domain says it). */}
          <span className="muted">{workspace?.expiresAt || me?.email.endsWith(SANDBOX_EMAIL_DOMAIN) ? 'Demo visitor' : me?.email}</span>
          {error && <span className="error" role="alert">{error}</span>}
          <button className="btn" onClick={logout}>Sign out</button>
        </div>
      </div>
      {workspace?.readOnly && (
        <div style={{ background: '#fff4e5', borderTop: '1px solid #f5dfb8' }}>
          <div className="container row" style={{ ...width, justifyContent: 'space-between', paddingBlock: 10 }}>
            <span className="small" style={{ color: '#6b4300' }} role="status">
              {copying ? 'Opening your own copy of the demo: change anything there, nobody else sees it…' : 'This shared demo is read-only.'}
            </span>
            {!copying && (
              <button className="btn btn-primary" onClick={makeCopy}>
                Make my editable copy
              </button>
            )}
          </div>
        </div>
      )}
    </header>
  );
}
