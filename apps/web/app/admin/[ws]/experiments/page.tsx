'use client';

import { CreateExperimentRequest, type Experiment, type ExperimentSummary } from '@funnel-lab/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { AdminHeader } from '@/components/admin-header';
import { audienceText, conditionText, GroupTag, SplitBar, StartPauseButton, StatusLabel } from '@/components/experiments/parts';
import { api } from '@/lib/api';
import { keys, useExperiments, useFunnels, useWorkspace } from '@/lib/queries';

/** All A/B tests of the workspace: status, split, audience, participants, and start / pause in place. */
export default function ExperimentsPage() {
  const { ws } = useParams<{ ws: string }>();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { canEdit, workspace } = useWorkspace(ws);
  // The read-only demo shows the controls switched off (the banner offers an editable copy); other viewers see none.
  const showControls = canEdit || !!workspace?.readOnly;
  const tests = useExperiments(ws);
  const funnels = useFunnels(ws);
  const [form, setForm] = useState({ name: '', entry: '', challenger: '' });
  const [error, setError] = useState<string | null>(null);

  const create = useMutation({
    mutationFn: (body: CreateExperimentRequest) => api<Experiment>(`/workspaces/${ws}/experiments`, { method: 'POST', body }),
    onSuccess: (exp) => {
      void queryClient.invalidateQueries({ queryKey: keys.experiments(ws) });
      router.push(`/admin/${ws}/experiments/${exp.id}`);
    },
    onError: (err) => setError(err.message),
  });
  const act = useMutation({
    mutationFn: ({ id, action }: { id: string; action: 'start' | 'pause' }) => api<Experiment>(`/workspaces/${ws}/experiments/${id}/${action}`, { method: 'POST' }),
    onSuccess: () => setError(null),
    onError: (err) => setError(err.message),
    onSettled: () => queryClient.invalidateQueries({ queryKey: keys.experiments(ws) }),
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    // A new test starts as an even split of all traffic between two funnels; the test page refines it.
    const parsed = CreateExperimentRequest.safeParse({
      name: form.name.trim(),
      traffic: 100,
      variants: [
        { key: 'A', funnelId: form.entry, weight: 50 },
        { key: 'B', funnelId: form.challenger, weight: 50 },
      ],
      conditions: [],
    });
    if (!parsed.success) return setError(parsed.error.issues[0]?.message ?? 'Check the form');
    setError(null);
    create.mutate(parsed.data);
  }

  const funnelOptions = funnels.data ?? [];

  return (
    <>
      <AdminHeader ws={ws} />
      <main className="container stack">
        <div className="stack" style={{ gap: 4 }}>
          <h1 style={{ margin: 0 }}>A/B tests</h1>
          <p className="muted small" style={{ margin: 0 }}>
            A test splits the visitors of an entry funnel between several funnels after its first step. All funnels of a test start with
            the same first step.
          </p>
        </div>

        {showControls && (
          <form className="card stack" onSubmit={submit} aria-label="New A/B test">
            <strong>New test</strong>
            <div className="row" style={{ alignItems: 'end' }}>
              <label style={{ flex: '2 1 220px' }}>
                Name
                <input className="input" placeholder="e.g. Short quiz vs full quiz" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
              </label>
              {/* Choosing the challenger as the entry clears the challenger: the list below no longer offers it. */}
              <label style={{ flex: '1 1 180px' }}>
                Entry funnel (group A)
                <select className="input" value={form.entry} onChange={(e) => setForm({ ...form, entry: e.target.value, challenger: form.challenger === e.target.value ? '' : form.challenger })}>
                  <option value="">Choose…</option>
                  {funnelOptions.map((f) => (
                    <option key={f.id} value={f.id}>{f.name}</option>
                  ))}
                </select>
              </label>
              <label style={{ flex: '1 1 180px' }}>
                Challenger (group B)
                <select className="input" value={form.challenger} onChange={(e) => setForm({ ...form, challenger: e.target.value })}>
                  <option value="">Choose…</option>
                  {funnelOptions.filter((f) => f.id !== form.entry).map((f) => (
                    <option key={f.id} value={f.id}>{f.name}</option>
                  ))}
                </select>
              </label>
              <button className="btn btn-primary" disabled={!canEdit || create.isPending || !form.entry || !form.challenger}>
                + Create test
              </button>
            </div>
          </form>
        )}
        {error && <p className="error" role="alert">{error}</p>}

        {tests.isPending && <p className="muted">Loading…</p>}
        {tests.error && <p className="error">{tests.error.message}</p>}
        {tests.data?.length === 0 && (
          <div className="card muted small">No tests yet.{canEdit ? ' Create one above: pick the funnel your traffic lands on and a challenger.' : ''}</div>
        )}

        {tests.data && tests.data.length > 0 && (
          <div className="card" style={{ padding: 0, overflowX: 'auto' }}>
            <table className="table">
              <thead>
                <tr>
                  <th style={{ paddingLeft: 20 }}>Test</th>
                  <th>Status</th>
                  <th>Groups</th>
                  <th>Audience</th>
                  <th>Participants</th>
                  {showControls && <th aria-label="Actions" />}
                </tr>
              </thead>
              <tbody>
                {tests.data.map((t) => (
                  <Row key={t.id} ws={ws} t={t} canEdit={showControls} busy={!canEdit || act.isPending} onAction={(action) => act.mutate({ id: t.id, action })} />
                ))}
              </tbody>
            </table>
          </div>
        )}
      </main>
    </>
  );
}

function Row({ ws, t, canEdit, busy, onAction }: { ws: string; t: ExperimentSummary; canEdit: boolean; busy: boolean; onAction: (a: 'start' | 'pause') => void }) {
  return (
    <tr data-testid={`test-${t.name}`}>
      <td style={{ paddingLeft: 20 }}>
        <Link href={`/admin/${ws}/experiments/${t.id}`} style={{ fontWeight: 600 }}>
          {t.name}
        </Link>
        <div className="muted small">entry: {t.variants[0]?.funnel?.name ?? 'deleted funnel'}</div>
      </td>
      <td>
        <StatusLabel status={t.status} winner={t.winner} />
      </td>
      <td style={{ minWidth: 200 }}>
        <SplitBar variants={t.variants} />
        <div className="stack" style={{ gap: 2, marginTop: 6 }}>
          {t.variants.map((v, i) => (
            <span key={v.key} className="row small" style={{ gap: 6, flexWrap: 'nowrap' }}>
              <GroupTag index={i} /> {v.funnel?.name ?? 'deleted funnel'} · {v.weight}%
            </span>
          ))}
        </div>
      </td>
      <td className="small">
        {audienceText(t)}
        {t.conditions.map((c, i) => (
          <div key={i} className="muted">{conditionText(c, t.entryStep)}</div>
        ))}
      </td>
      <td>{t.participants}</td>
      {canEdit && (
        <td style={{ textAlign: 'right', paddingRight: 20 }}>
          <StartPauseButton test={t} busy={busy} onAction={onAction} />
        </td>
      )}
    </tr>
  );
}
