'use client';

import { FunnelDraft, validateFunnelGraph, type FunnelDetail, type GraphIssue, type PublishResult } from '@funnel-lab/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useMemo, useState } from 'react';
import { AdminHeader } from '@/components/admin-header';
import { FunnelOutline } from '@/components/funnel-outline';
import { api, ApiError } from '@/lib/api';
import { keys, useFunnel, useWorkspace } from '@/lib/queries';

type Check =
  | { kind: 'json'; message: string }
  | { kind: 'shape'; issues: GraphIssue[] }
  | { kind: 'graph'; draft: FunnelDraft; issues: GraphIssue[] };

/** Runs the same checks as the API: JSON → shape (can be saved) → graph (can be published). */
function check(text: string): Check {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (e) {
    return { kind: 'json', message: (e as Error).message };
  }
  const parsed = FunnelDraft.safeParse(json);
  if (!parsed.success) {
    return { kind: 'shape', issues: parsed.error.issues.map((i) => ({ path: i.path.map((p) => (typeof p === 'symbol' ? String(p) : p)), message: i.message })) };
  }
  return { kind: 'graph', draft: parsed.data, issues: validateFunnelGraph(parsed.data) };
}

const formatPath = (path: (string | number)[]) => path.join('.') || 'config';

function Editor({ ws, funnel, canEdit, onReload }: { ws: string; funnel: FunnelDetail; canEdit: boolean; onReload: () => Promise<void> }) {
  const queryClient = useQueryClient();
  const [name, setName] = useState(funnel.name);
  const [text, setText] = useState(() => JSON.stringify(funnel.draft, null, 2));
  const [message, setMessage] = useState<{ tone: 'error' | 'ok'; text: string; issues?: GraphIssue[] } | null>(null);
  const [conflict, setConflict] = useState(false);
  const result = useMemo(() => check(text), [text]);
  const dirty = name !== funnel.name || text !== JSON.stringify(funnel.draft, null, 2);

  const save = useMutation({
    mutationFn: (draft: FunnelDraft) =>
      api<FunnelDetail>(`/workspaces/${ws}/funnels/${funnel.id}`, { method: 'PATCH', body: { name, draft, revision: funnel.revision } }),
    onSuccess: (updated) => {
      queryClient.setQueryData(keys.funnel(ws, funnel.id), updated);
      // The server returns the normalised draft (zod defaults filled in): show exactly what is stored.
      setText(JSON.stringify(updated.draft, null, 2));
      setName(updated.name);
      void queryClient.invalidateQueries({ queryKey: keys.funnels(ws) });
      setMessage({ tone: 'ok', text: 'Saved' });
    },
    onError: (err) => {
      if (err instanceof ApiError && err.status === 409) setConflict(true);
      else setMessage({ tone: 'error', text: err.message, issues: err instanceof ApiError ? err.problem.issues : undefined });
    },
  });

  const publish = useMutation({
    mutationFn: () => api<PublishResult>(`/workspaces/${ws}/funnels/${funnel.id}/publish`, { method: 'POST' }),
    onSuccess: (res) => {
      void queryClient.invalidateQueries({ queryKey: keys.funnel(ws, funnel.id) });
      void queryClient.invalidateQueries({ queryKey: keys.funnels(ws) });
      setMessage({ tone: 'ok', text: `Published version ${res.version}` });
    },
    onError: (err) => setMessage({ tone: 'error', text: err.message, issues: err instanceof ApiError ? err.problem.issues : undefined }),
  });

  const reload = onReload;

  const canSave = canEdit && dirty && result.kind === 'graph' && !save.isPending;
  const canPublish = canEdit && !dirty && funnel.hasUnpublishedChanges && result.kind === 'graph' && result.issues.length === 0 && !publish.isPending;
  const issues = result.kind === 'json' ? [{ path: [], message: `Invalid JSON: ${result.message}` }] : result.issues;

  return (
    <div className="stack">
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <div className="row">
          <Link href={`/admin/${ws}`} className="small">← Funnels</Link>
          <span className="muted small">/{funnel.slug} · revision {funnel.revision}</span>
          {funnel.publishedVersion ? <span className="badge badge-ok">v{funnel.publishedVersion} live</span> : <span className="badge">never published</span>}
          {funnel.publishedVersion && funnel.hasUnpublishedChanges && <span className="badge badge-warn">unpublished changes</span>}
        </div>
        <div className="row">
          <button className="btn" disabled={!canSave} onClick={() => result.kind === 'graph' && save.mutate(result.draft)}>
            {save.isPending ? 'Saving…' : 'Save draft'}
          </button>
          <button
            className="btn btn-primary"
            disabled={!canPublish}
            title={dirty ? 'Save the draft first' : undefined}
            onClick={() => publish.mutate()}
          >
            {publish.isPending ? 'Publishing…' : 'Publish'}
          </button>
        </div>
      </div>

      {!canEdit && <p className="notice">You can look around, but this workspace is read-only for you.</p>}
      {conflict && (
        <p className="notice" role="alert">
          Someone else saved this funnel while you were editing. <button className="btn" onClick={reload}>Load their version</button> (your unsaved changes will be lost)
        </p>
      )}
      {message && (
        <div className={message.tone === 'error' ? 'error' : 'small'} role="status" style={message.tone === 'ok' ? { color: 'var(--success)' } : undefined}>
          {message.text}
          {message.issues && (
            <ul>
              {message.issues.map((i, n) => <li key={n}><code>{formatPath(i.path)}</code>: {i.message}</li>)}
            </ul>
          )}
        </div>
      )}

      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 3fr) minmax(0, 2fr)', gap: 16, alignItems: 'start' }}>
        <div className="card stack">
          <label>
            Name
            <input className="input" value={name} readOnly={!canEdit} onChange={(e) => setName(e.target.value)} />
          </label>
          <label>
            Config (JSON)
            <textarea className="textarea" spellCheck={false} value={text} readOnly={!canEdit} onChange={(e) => setText(e.target.value)} />
          </label>
        </div>
        <div className="stack">
          <div className="card stack">
            <h3>Checks</h3>
            {issues.length === 0 ? (
              <p className="small" style={{ color: 'var(--success)' }}>Ready to publish: the graph is valid.</p>
            ) : (
              <ul className="small" style={{ margin: 0, paddingLeft: 18 }}>
                {issues.map((i, n) => (
                  <li key={n} className="error"><code>{formatPath(i.path)}</code>: {i.message}</li>
                ))}
              </ul>
            )}
            {result.kind === 'graph' && issues.length > 0 && <p className="muted small">Drafts with graph issues can be saved but not published.</p>}
          </div>
          {result.kind === 'graph' && (
            <div className="card stack">
              <h3>Outline</h3>
              <FunnelOutline draft={result.draft} />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export default function FunnelPage() {
  const { ws, id } = useParams<{ ws: string; id: string }>();
  const { canEdit } = useWorkspace(ws);
  const funnel = useFunnel(ws, id);
  const queryClient = useQueryClient();
  // Bumped after a conflict: remounts the editor so its local state is rebuilt from the latest server copy.
  const [generation, setGeneration] = useState(0);
  const reload = async () => {
    await queryClient.refetchQueries({ queryKey: keys.funnel(ws, id) });
    setGeneration((g) => g + 1);
  };

  return (
    <>
      <AdminHeader ws={ws} />
      <main className="container">
        {funnel.isPending && <p className="muted">Loading…</p>}
        {funnel.error && <p className="error">{funnel.error.message}</p>}
        {funnel.data && <Editor key={generation} ws={ws} funnel={funnel.data} canEdit={canEdit} onReload={reload} />}
      </main>
    </>
  );
}
