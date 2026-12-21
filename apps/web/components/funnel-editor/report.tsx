'use client';

import { useState } from 'react';
import { useFunnelReport } from '@/lib/queries';
import styles from './funnel-editor.module.css';

const DAY_MS = 24 * 3600_000;
const iso = (d: Date) => d.toISOString().slice(0, 10);
const PRESETS = [7, 30, 90] as const;
const pct = (n: number, of: number) => (of > 0 ? `${Math.round((n / of) * 100)}%` : '—');

/**
 * Where visitors drop off, over a date range (UTC days, from the daily rollup): the live version's steps in order,
 * each with its share of the first step and the loss from the step before, then checkouts opened and confirmed.
 * Steps are visitor-days, not unique visitors: the rollup keeps per-day uniques, which can't be deduplicated across
 * days, and demo traffic exists only in the rollup.
 */
export function ReportCard({ ws, id }: { ws: string; id: string }) {
  const today = iso(new Date());
  const [range, setRange] = useState({ from: iso(new Date(Date.now() - 6 * DAY_MS)), to: today });
  const { data, error, isFetching } = useFunnelReport(ws, id, range.from, range.to);
  const preset = (days: number) => setRange({ from: iso(new Date(Date.now() - (days - 1) * DAY_MS)), to: today });
  const active = PRESETS.find((d) => range.to === today && range.from === iso(new Date(Date.now() - (d - 1) * DAY_MS)));
  const first = data?.steps[0]?.visitors ?? 0;
  const paywall = data?.steps.find((s) => s.type === 'paywall')?.stepId ?? null;
  // `share`: of the first step (steps only: checkouts count visitors without analytics consent too).
  // `from`: the row the loss is measured from (the one step leading here; checkouts from the paywall).
  const rows = data
    ? [
        ...data.steps.map((s) => ({ key: s.stepId, label: s.title, kind: s.type, value: s.visitors, share: true, from: s.previous })),
        { key: '__checkout', label: 'Checkouts opened (attempts)', kind: 'checkout', value: data.checkoutStarts, share: false, from: paywall },
        { key: '__paid', label: 'Subscribed (confirmed)', kind: 'payment', value: data.purchases, share: false, from: '__checkout' },
      ]
    : [];
  const valueOf = (key: string | null) => rows.find((r) => r.key === key)?.value ?? null;
  const loss = (value: number, previous: number | null) =>
    previous === null || previous === 0 || value > previous ? '—' : value === previous ? '0%' : `−${Math.max(1, Math.round((1 - value / previous) * 100))}%`;
  const max90 = (from: string) => {
    const end = iso(new Date(new Date(from).getTime() + 89 * DAY_MS));
    return end < today ? end : today;
  };
  const top = Math.max(1, ...rows.map((r) => r.value));
  const empty = data && rows.every((r) => r.value === 0);
  return (
    <div className="card stack" aria-busy={isFetching}>
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <h3 style={{ margin: 0 }}>Drop-off</h3>
        <div className="row" style={{ gap: 6 }} role="group" aria-label="Date range">
          {PRESETS.map((d) => (
            <button key={d} className="btn btn-small" aria-pressed={active === d} onClick={() => preset(d)}>
              {d} days
            </button>
          ))}
          <input className="input" type="date" aria-label="From" value={range.from} max={range.to} min={iso(new Date(new Date(range.to).getTime() - 89 * DAY_MS))} onChange={(e) => e.target.value && setRange({ ...range, from: e.target.value })} style={{ width: 150 }} />
          <input className="input" type="date" aria-label="To" value={range.to} min={range.from} max={max90(range.from)} onChange={(e) => e.target.value && setRange({ ...range, to: e.target.value })} style={{ width: 150 }} />
        </div>
      </div>
      {error && <p className="error small" style={{ margin: 0 }}>{error.message}</p>}
      {range.from > today && <p className="muted small" style={{ margin: 0 }}>These dates are in the future: nothing to count yet.</p>}
      {empty && range.from <= today && <p className="muted small" style={{ margin: 0 }}>No visits yet. Open the live funnel to see the numbers move.</p>}
      {data && !empty && (
        <table className={`table ${styles.report}`}>
          <thead>
            <tr>
              <th>Step</th>
              <th>
                <abbr title="Unique visitors per day, added up over the range: someone who came back on another day counts once for each day">
                  Visitor-days
                </abbr>
              </th>
              <th>Of first step</th>
              <th>Lost on the way here</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => {
              return (
                <tr key={r.key} data-kind={r.kind}>
                  <td>
                    {r.label} <span className="muted small">{r.kind}</span>
                    <div className={styles.viewBar} style={{ width: `${(r.value / top) * 100}%` }} aria-hidden="true" />
                  </td>
                  <td>{r.value}</td>
                  <td>{r.share ? pct(r.value, first) : ''}</td>
                  <td>{i === 0 ? '' : loss(r.value, valueOf(r.from))}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      <p className="muted small" style={{ margin: 0 }}>
        UTC days, updated every minute. Steps count visitor-days: unique visitors per day, added up (someone back on another day counts once more); a branching funnel
        skips steps, so a branch or a merge shows no loss. Checkouts count every attempt, so they can exceed the paywall's visitors. Only visitors who allowed analytics are counted; checkouts count everyone.
      </p>
    </div>
  );
}
