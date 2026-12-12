'use client';

import { CreateFunnelRequest, type FunnelDetail } from '@funnel-lab/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { AdminHeader } from '@/components/admin-header';
import { api, ApiError } from '@/lib/api';
import { keys, useFunnels, useWorkspace } from '@/lib/queries';

/**
 * URL slug from the name. Names in Cyrillic, CJK or only punctuation have no Latin letters left, and a
 * one-letter name is too short: those get a random suffix instead of an error about a field the user never sees.
 */
function slugify(name: string) {
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 48).replace(/^-+|-+$/g, '');
  return base.length >= 2 ? base : `${base || 'funnel'}-${randomSuffix()}`;
}

const randomSuffix = () => Math.random().toString(36).slice(2, 8).padEnd(6, '0');

export default function WorkspacePage() {
  const { ws } = useParams<{ ws: string }>();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { canEdit, error: meError } = useWorkspace(ws);
  const funnels = useFunnels(ws);
  const [name, setName] = useState('');
  const [template, setTemplate] = useState<'fitness' | 'blank'>('fitness');
  const [error, setError] = useState<string | null>(null);

  const create = useMutation({
    mutationFn: (body: CreateFunnelRequest) => api<FunnelDetail>(`/workspaces/${ws}/funnels`, { method: 'POST', body }),
    onSuccess: (funnel) => {
      void queryClient.invalidateQueries({ queryKey: keys.funnels(ws) });
      router.push(`/admin/${ws}/funnels/${funnel.id}`);
    },
    // The database's unique key is the URL slug (names are checked above): a 409 means the address is taken,
    // e.g. by a funnel created in another tab since the list loaded.
    onError: (err, body) =>
      setError(err instanceof ApiError && err.status === 409 ? `The address /${body.slug} is already taken by another funnel: try a different name` : err.message),
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) return setError('Enter a name for the funnel');
    const existing = funnels.data ?? [];
    if (existing.some((f) => f.name.toLowerCase() === trimmed.toLowerCase())) return setError('A funnel with this name already exists');
    // Different names can share a slug ("Yoga!" and "Yoga?"): keep the name, make the URL unique.
    let slug = slugify(trimmed);
    if (existing.some((f) => f.slug === slug)) slug = `${slug.slice(0, 41).replace(/-+$/, '')}-${randomSuffix()}`;
    const parsed = CreateFunnelRequest.safeParse({ name: trimmed, slug, template });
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
            <label style={{ minWidth: 220 }}>
              Start from
              <select className="input" value={template} onChange={(e) => setTemplate(e.target.value as 'fitness' | 'blank')}>
                <option value="fitness">Fitness quiz (example)</option>
                <option value="blank">Blank: question → email → paywall</option>
              </select>
            </label>
            <button className="btn btn-primary" style={{ alignSelf: 'end' }} disabled={create.isPending}>
              Create funnel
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
