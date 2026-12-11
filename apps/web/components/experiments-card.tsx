'use client';

import type { CreateExperimentRequest, Experiment } from '@funnel-lab/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '@/lib/api';
import { keys, useExperiments } from '@/lib/queries';

const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
const pp = (x: number) => `${x >= 0 ? '+' : ''}${(x * 100).toFixed(1)} pp`;
/** Below this the split itself is broken (SRM) and no result of the test can be trusted. */
const SRM_ALARM = 0.001;

/**
 * A/B tests of the paywall copy: create (A = current copy, B = new headline/button), start, read, stop.
 * The verdict waits for the planned sample size: stopping at the first p < 0.05 ("peeking") finds effects that are not there.
 */
export function ExperimentsCard({ ws, id, live, canEdit }: { ws: string; id: string; live: boolean; canEdit: boolean }) {
  const { data, error } = useExperiments(ws, id);
  const queryClient = useQueryClient();
  const refresh = () => queryClient.invalidateQueries({ queryKey: [...keys.funnel(ws, id), 'experiments'] });
  const [form, setForm] = useState({ key: '', headline: '', cta: '' });

  const create = useMutation({
    mutationFn: () => {
      const copy = Object.fromEntries(Object.entries({ headline: form.headline.trim(), cta: form.cta.trim() }).filter(([, v]) => v));
      const body: CreateExperimentRequest = {
        key: form.key.trim(),
        mde: 0.2,
        variants: [{ key: 'A', weight: 50, copy: {} }, { key: 'B', weight: 50, copy }],
      };
      return api<Experiment>(`/workspaces/${ws}/funnels/${id}/experiments`, { method: 'POST', body });
    },
    onSuccess: () => {
      setForm({ key: '', headline: '', cta: '' });
      return refresh();
    },
  });
  const act = useMutation({
    mutationFn: ({ exp, action }: { exp: string; action: 'start' | 'stop' }) =>
      api<Experiment>(`/workspaces/${ws}/funnels/${id}/experiments/${exp}/${action}`, { method: 'POST' }),
    onSettled: refresh,
  });

  return (
    <div className="card stack">
      <h3>A/B tests · paywall copy</h3>
      {error && <p className="error small">{error.message}</p>}
      {(act.error || create.error) && <p className="error small" role="alert">{(act.error ?? create.error)!.message}</p>}
      {data?.length === 0 && <p className="muted small">No tests yet. Visitors who allowed analytics are split between variants when they reach the paywall.</p>}
      {data?.map((exp) => (
        <ExperimentRow key={exp.id} exp={exp} canEdit={canEdit && live} busy={act.isPending} onAction={(action) => act.mutate({ exp: exp.id, action })} />
      ))}
      {canEdit && (
        <form
          className="stack"
          style={{ gap: 8 }}
          onSubmit={(e) => {
            e.preventDefault();
            create.mutate();
          }}
        >
          <p className="small" style={{ margin: 0 }}><strong>New test</strong> · A keeps the current copy, B gets yours (50/50)</p>
          <input className="input" required placeholder="key, e.g. paywall-headline" pattern="[a-z0-9][a-z0-9-]{1,39}" aria-label="Test key" value={form.key} onChange={(e) => setForm({ ...form, key: e.target.value })} />
          <input className="input" placeholder="B: headline" maxLength={300} aria-label="Variant B headline" value={form.headline} onChange={(e) => setForm({ ...form, headline: e.target.value })} />
          <input className="input" placeholder="B: button text" maxLength={300} aria-label="Variant B button text" value={form.cta} onChange={(e) => setForm({ ...form, cta: e.target.value })} />
          <button className="btn" disabled={create.isPending || (!form.headline.trim() && !form.cta.trim())}>Create draft</button>
        </form>
      )}
    </div>
  );
}

function ExperimentRow({ exp, canEdit, busy, onAction }: { exp: Experiment; canEdit: boolean; busy: boolean; onAction: (a: 'start' | 'stop') => void }) {
  const { variants, srmPValue, neededPerVariant } = exp.results;
  const minVisitors = Math.min(...variants.map((v) => v.visitors));
  const enough = neededPerVariant !== null && minVisitors >= neededPerVariant;
  const srm = srmPValue < SRM_ALARM;
  return (
    <div className="stack" style={{ gap: 6, borderTop: '1px solid var(--border)', paddingTop: 10 }} data-testid={`experiment-${exp.key}`}>
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <span>
          <code>{exp.key}</code>{' '}
          <span className={exp.status === 'running' ? 'badge badge-ok' : 'badge'}>{exp.status}</span>
        </span>
        {canEdit && exp.status === 'draft' && <button className="btn" disabled={busy} onClick={() => onAction('start')}>Start</button>}
        {canEdit && exp.status === 'running' && <button className="btn" disabled={busy} onClick={() => onAction('stop')}>Stop</button>}
      </div>
      {srm && (
        <p className="notice" role="alert" style={{ margin: 0 }}>
          ⚠ Sample ratio mismatch (p = {srmPValue.toExponential(1)}): the split does not match the planned weights. Results cannot be trusted; check
          the assignment and tracking.
        </p>
      )}
      {exp.status !== 'draft' && (
        <table className="small" style={{ width: '100%' }}>
          <thead>
            <tr className="muted" style={{ textAlign: 'left' }}><th>Variant</th><th>Visitors</th><th>Subscribed</th><th>Rate</th><th>vs A (95% CI)</th><th>p</th></tr>
          </thead>
          <tbody>
            {variants.map((v) => (
              <tr key={v.key}>
                <td>{v.key}</td>
                <td>{v.visitors}</td>
                <td>{v.purchases}</td>
                <td>{v.visitors ? pct(v.purchases / v.visitors) : '—'}</td>
                <td>{v.vsControl ? `${pp(v.vsControl.diff)} (${pp(v.vsControl.ci[0])} … ${pp(v.vsControl.ci[1])})` : 'control'}</td>
                <td>{v.vsControl ? v.vsControl.pValue.toFixed(3) : ''}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {exp.status !== 'draft' && (
        <p className="muted small" style={{ margin: 0 }}>
          {neededPerVariant === null
            ? 'Sample size: waiting for the first purchases in A to know the baseline rate.'
            : enough
              ? `Planned sample reached (${neededPerVariant} per variant): the p-value can be read now.`
              : `Do not call it yet: ${minVisitors} of ~${neededPerVariant} visitors per variant needed to detect a ${Math.round(exp.mde * 100)}% lift (estimated from A's rate so far).`}
        </p>
      )}
    </div>
  );
}
