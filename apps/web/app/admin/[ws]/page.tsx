'use client';

import { CreateFunnelRequest, type FunnelDetail } from '@funnel-lab/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { AdminHeader } from '@/components/admin-header';
import { api, ApiError } from '@/lib/api';
import { keys, useFunnels, useWorkspace } from '@/lib/queries';

const slugify = (s: string) => s.toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48);

export default function WorkspacePage() {
  const { ws } = useParams<{ ws: string }>();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { canEdit, error: meError } = useWorkspace(ws);
  const funnels = useFunnels(ws);
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);

  const create = useMutation({
    mutationFn: (body: CreateFunnelRequest) => api<FunnelDetail>(`/workspaces/${ws}/funnels`, { method: 'POST', body }),
    onSuccess: (funnel) => {
      void queryClient.invalidateQueries({ queryKey: keys.funnels(ws) });
      router.push(`/admin/${ws}/funnels/${funnel.id}`);
    },
    onError: (err) => setError(err instanceof ApiError && err.status === 409 ? 'A funnel with this name already exists' : err.message),
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    const parsed = CreateFunnelRequest.safeParse({ name, slug: slugify(name) });
    if (!parsed.success) return setError(parsed.error.issues[0]?.message ?? 'Invalid name');
    setError(null);
    create.mutate(parsed.data);
  }

  const notFound = funnels.error instanceof ApiError && funnels.error.status === 404;

  return (
    <>
      <AdminHeader ws={ws} />
      <main className="container stack">
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <h1>Funnels</h1>
        </div>

        {canEdit && (
          <form className="card row" onSubmit={submit}>
            <label style={{ flex: 1, minWidth: 240 }}>
              New funnel
              <input className="input" placeholder="e.g. Yoga quiz — spring" value={name} onChange={(e) => setName(e.target.value)} />
            </label>
            <button className="btn btn-primary" style={{ alignSelf: 'end' }} disabled={create.isPending}>
              Create from template
            </button>
            {error && <p className="error" role="alert" style={{ width: '100%' }}>{error}</p>}
          </form>
        )}

        {(meError || notFound) && <p className="error">Workspace not found or you do not have access.</p>}
        {funnels.isPending && <p className="muted">Loading…</p>}
        {funnels.data?.length === 0 && <p className="muted">No funnels yet.</p>}

        <div className="stack">
          {funnels.data?.map((f) => (
            <Link key={f.id} href={`/admin/${ws}/funnels/${f.id}`} className="card row" style={{ justifyContent: 'space-between', color: 'inherit', textDecoration: 'none' }}>
              <div>
                <b>{f.name}</b>
                <div className="muted small">/{f.slug} · edited {new Date(f.updatedAt).toLocaleString()}</div>
              </div>
              <div className="row">
                {f.publishedVersion ? <span className="badge badge-ok">v{f.publishedVersion} live</span> : <span className="badge">draft</span>}
                {f.publishedVersion && f.hasUnpublishedChanges && <span className="badge badge-warn">unpublished changes</span>}
              </div>
            </Link>
          ))}
        </div>
      </main>
    </>
  );
}
