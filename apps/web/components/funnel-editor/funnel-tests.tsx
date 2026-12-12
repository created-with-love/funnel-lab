'use client';

import type { Experiment } from '@funnel-lab/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useState } from 'react';
import { StartPauseButton, StatusLabel } from '@/components/experiments/parts';
import { api } from '@/lib/api';
import { keys, useExperiments } from '@/lib/queries';

/** The A/B tests this funnel takes part in, with start / pause. Results and settings are on each test's page. */
export function FunnelTestsCard({ ws, funnelId, canEdit }: { ws: string; funnelId: string; canEdit: boolean }) {
  const queryClient = useQueryClient();
  const tests = useExperiments(ws);
  const [error, setError] = useState<string | null>(null);
  const act = useMutation({
    mutationFn: ({ id, action }: { id: string; action: 'start' | 'pause' }) => api<Experiment>(`/workspaces/${ws}/experiments/${id}/${action}`, { method: 'POST' }),
    onSuccess: () => setError(null),
    onError: (err) => setError(err.message),
    onSettled: () => queryClient.invalidateQueries({ queryKey: keys.experiments(ws) }),
  });
  const mine = (tests.data ?? []).filter((t) => t.variants.some((v) => v.funnelId === funnelId));

  return (
    <div className="card stack">
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <h3 style={{ margin: 0 }}>A/B tests</h3>
        <Link className="small" href={`/admin/${ws}/experiments`}>All tests →</Link>
      </div>
      {tests.error && <p className="error small">{tests.error.message}</p>}
      {tests.data && mine.length === 0 && <p className="muted small" style={{ margin: 0 }}>This funnel is not in any test.</p>}
      {mine.map((t) => {
        const group = t.variants.find((v) => v.funnelId === funnelId)!;
        return (
          <div key={t.id} className="row" style={{ justifyContent: 'space-between', flexWrap: 'nowrap' }}>
            <div style={{ minWidth: 0 }}>
              <Link href={`/admin/${ws}/experiments/${t.id}`} style={{ fontWeight: 600 }}>{t.name}</Link>
              <div className="muted small">
                group {group.key} · {group.weight}% · {t.participants} participants
              </div>
            </div>
            <div className="row" style={{ gap: 8, flexWrap: 'nowrap' }}>
              <StatusLabel status={t.status} winner={t.winner} />
              {canEdit && <StartPauseButton test={t} busy={act.isPending} onAction={(action) => act.mutate({ id: t.id, action })} />}
            </div>
          </div>
        );
      })}
      {error && <p className="error small" role="alert">{error}</p>}
    </div>
  );
}
