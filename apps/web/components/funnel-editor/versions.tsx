'use client';

import type { FunnelDraft } from '@funnel-lab/contracts';
import { useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';
import { useFunnelVersions } from '@/lib/queries';

/**
 * Published versions, newest first. "Load into editor" puts a version's config in the editor as unsaved changes:
 * nothing changes until "Save draft" (same revision check as any edit), and "Publish" makes it live again.
 */
export function VersionsCard({ ws, id, dirty, canEdit, onLoad }: { ws: string; id: string; dirty: boolean | 'stale'; canEdit: boolean; onLoad: (draft: FunnelDraft, version: number) => void }) {
  // Edits typed while a version loads must not be replaced: checked again when it arrives.
  const blocked = useRef(dirty);
  useEffect(() => {
    blocked.current = dirty;
  }, [dirty]);
  const { data, error } = useFunnelVersions(ws, id);
  const [loading, setLoading] = useState<number | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  async function load(version: number) {
    setLoading(version);
    setFailure(null);
    try {
      const draft = await api<FunnelDraft>(`/workspaces/${ws}/funnels/${id}/versions/${version}`);
      if (blocked.current) setFailure('Not loaded: the editor changed meanwhile. Save or undo your changes first.');
      else onLoad(draft, version);
    } catch (err) {
      setFailure((err as Error).message);
    } finally {
      setLoading(null);
    }
  }
  return (
    <div className="card stack">
      <h3 style={{ margin: 0 }}>Version history</h3>
      {error && <p className="error small" style={{ margin: 0 }}>{error.message}</p>}
      {data?.length === 0 && <p className="muted small" style={{ margin: 0 }}>Not published yet: each publish adds a version here.</p>}
      {data && data.length > 0 && (
        <ul className="stack" style={{ listStyle: 'none', margin: 0, padding: 0, gap: 6 }}>
          {data.map((v) => (
            <li key={v.version} className="row" style={{ justifyContent: 'space-between' }}>
              <span>
                <b>v{v.version}</b> <span className="muted small">· {new Date(v.publishedAt).toLocaleString()} · {v.steps} steps</span>
                {v.live && <span className="badge" style={{ marginLeft: 6 }}>live</span>}
              </span>
              {canEdit && (
                <button
                  className="btn btn-small"
                  disabled={!!dirty || loading !== null}
                  title={dirty === 'stale' ? 'Someone else saved: load their version first' : dirty ? 'Save or undo your changes first' : undefined}
                  aria-label={`Load version ${v.version} into the editor`}
                  onClick={() => void load(v.version)}
                >
                  {loading === v.version ? 'Loading…' : 'Load into editor'}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {failure && <p className="error small" role="alert" style={{ margin: 0 }}>{failure}</p>}
      <p className="muted small" style={{ margin: 0 }}>Loading a version changes only the editor; save the draft to keep it, publish to make it live.</p>
    </div>
  );
}
