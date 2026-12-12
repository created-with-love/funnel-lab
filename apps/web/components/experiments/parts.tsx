'use client';

import type { Experiment, ExperimentCondition, ExperimentMetric, ExperimentStatus, ExperimentSummary } from '@funnel-lab/contracts';

/** Fixed order, never cycled: group A is always the first colour. Groups are also always labelled by letter. */
export const GROUP_COLORS = ['#4f46e5', '#0d9488', '#d97706', '#db2777'] as const;

const STATUS_TEXT: Record<ExperimentStatus, string> = { draft: 'Draft', running: 'Running', paused: 'Paused', ended: 'Ended' };

/** `winner`: an ended test that sends its traffic to group B–D says so ("Ended · ships B"). */
export function StatusLabel({ status, winner }: { status: ExperimentStatus; winner?: string | null }) {
  return (
    <span className="dot-status small" data-status={status} data-shipping={(status === 'ended' && !!winner) || undefined}>
      {STATUS_TEXT[status]}
      {status === 'ended' && winner ? ` · ships ${winner}` : ''}
    </span>
  );
}

/** Who goes where: one segment per group, as wide as its share. */
export function SplitBar({ variants }: { variants: ExperimentSummary['variants'] }) {
  return (
    <div className="split-bar" aria-hidden="true">
      {variants.map((v, i) => (
        <span key={v.key} style={{ width: `${v.weight}%`, background: GROUP_COLORS[i] }} />
      ))}
    </div>
  );
}

export function GroupTag({ index }: { index: number }) {
  return (
    <span
      style={{
        display: 'inline-grid',
        placeItems: 'center',
        width: 22,
        height: 22,
        borderRadius: 6,
        background: GROUP_COLORS[index],
        color: '#fff',
        fontWeight: 700,
        fontSize: '0.75rem',
        flex: 'none',
      }}
    >
      {'ABCD'[index]}
    </span>
  );
}

export function conditionText(c: ExperimentCondition, entryStep?: Experiment['entryStep']) {
  if (c.type === 'utm') return `${c.param} = ${c.value}`;
  if (c.type === 'country') return `Country: ${c.countries.join(', ')}`;
  const labels = c.optionIds.map((id) => entryStep?.options.find((o) => o.id === id)?.label ?? id);
  return `First answer: ${labels.join(' or ')}`;
}

export const audienceText = (e: Pick<ExperimentSummary, 'traffic' | 'conditions'>) =>
  `${e.traffic}% of ${e.conditions.length === 0 ? 'all visitors' : 'matching visitors'}`;

const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
const pp = (x: number) => `${x >= 0 ? '+' : ''}${(x * 100).toFixed(1)} pp`;
/** Below this the split itself is broken (SRM) and no result of the test can be trusted. */
const SRM_ALARM = 0.001;

/** The test's primary metric, as the admin reads it. */
export const METRIC_TEXT: Record<ExperimentMetric, string> = {
  subscribed: 'Subscribed (trials included)',
  paid: 'Paid (charged)',
  revenue: 'Revenue per visitor',
};

/** Minor units → "$1.23" in the results' currency (cents to two decimals, also per visitor). */
const money = (minor: number, currency: string | null) =>
  currency ? new Intl.NumberFormat('en', { style: 'currency', currency, minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(minor / 100) : '—';
const signedMoney = (minor: number, currency: string | null) => `${minor >= 0 ? '+' : '−'}${money(Math.abs(minor), currency)}`;

/**
 * Per group: visitors, checkouts, subscriptions (trials, paid), revenue per visitor, and the lift against A on the
 * test's metric with its 95 % interval. The verdict waits for the planned sample: stopping at the first p < 0.05
 * ("peeking") finds effects that are not there. `archived`: an earlier run, shown collapsed: its warning is plain
 * text, not an alert announced while hidden.
 */
export function Results({ exp, archived = false }: { exp: Experiment; archived?: boolean }) {
  const { variants, srmPValue, neededPerVariant, currency } = exp.results;
  const minVisitors = Math.min(...variants.map((v) => v.visitors));
  const enough = neededPerVariant !== null && minVisitors >= neededPerVariant;
  const revenue = exp.metric === 'revenue';
  // Without a single conversion on the metric there is nothing to compare: "+0.0 pp, p = 1" would look like a result.
  // Revenue comes only from payments, so trials alone do not count for it.
  const none = variants.every((v) => (exp.metric === 'subscribed' ? v.purchases : v.paid) === 0);
  const mixed = variants.some((v) => v.revenue === null);
  const diffText = (d: number) => (revenue ? signedMoney(d, currency) : pp(d));
  const primary = (key: ExperimentMetric) => (exp.metric === key ? { fontWeight: 600 } : undefined);
  if (exp.status === 'draft') return <p className="muted small">Results appear once the test starts.</p>;
  return (
    <div className="stack">
      {srmPValue < SRM_ALARM && (
        <p className="notice" role={archived ? undefined : 'alert'} style={{ margin: 0 }}>
          ⚠ Sample ratio mismatch (p = {srmPValue.toExponential(1)}): the split does not match the planned shares. Results cannot be
          trusted; check the assignment and tracking.
        </p>
      )}
      <div style={{ overflowX: 'auto' }}>
        <table className="table">
          <thead>
            <tr>
              <th>Group</th>
              <th>Visitors</th>
              <th>Checkouts</th>
              <th style={primary('subscribed')}>Subscribed</th>
              <th>Trials</th>
              <th style={primary('paid')}>Paid</th>
              <th style={primary('revenue')}>Revenue / visitor</th>
              <th>
                vs A (95% CI)<span className="sr-only">, {METRIC_TEXT[exp.metric]}</span>
              </th>
              <th>p-value</th>
            </tr>
          </thead>
          <tbody>
            {variants.map((v, i) => (
              <tr key={v.key}>
                <td>
                  <span className="row" style={{ gap: 8, flexWrap: 'nowrap' }}>
                    <GroupTag index={i} />
                    {exp.variants[i]?.funnel?.name ?? 'Deleted funnel'}
                  </span>
                </td>
                <td>{v.visitors}</td>
                <td>{v.checkoutStarts}</td>
                <td style={primary('subscribed')}>
                  {v.purchases}
                  {v.visitors > 0 && <span className="muted"> · {pct(v.purchases / v.visitors)}</span>}
                </td>
                <td>{v.trials}</td>
                <td style={primary('paid')}>
                  {v.paid}
                  {v.visitors > 0 && <span className="muted"> · {pct(v.paid / v.visitors)}</span>}
                </td>
                <td style={primary('revenue')}>{v.revenue === null ? 'mixed currencies' : v.visitors ? money(v.revenue / v.visitors, currency) : '—'}</td>
                <td>
                  {v.key === 'A'
                    ? 'control'
                    : !v.vsControl || none
                      ? revenue && mixed
                        ? 'not comparable'
                        : '—'
                      : `${diffText(v.vsControl.diff)} (${diffText(v.vsControl.ci[0])} … ${diffText(v.vsControl.ci[1])})`}
                </td>
                <td>{v.vsControl && !none ? v.vsControl.pValue.toFixed(3) : ''}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="muted small" style={{ margin: 0 }}>
        Compared on <b>{METRIC_TEXT[exp.metric].toLowerCase()}</b>
        {revenue
          ? mixed
            ? ': payments in several currencies cannot be added up, so revenue is not compared'
            : ' (first payment at the plan’s price; interval from a bootstrap, since revenue is mostly zeros; shown once each group has 5 payments)'
          : ''}
        . Paid: plans without a trial, or a trial that turned into a paying subscription.
      </p>
      <p className="muted small" style={{ margin: 0 }}>
        {neededPerVariant === null
          ? `Sample size: waiting for the first ${revenue ? 'revenue' : exp.metric === 'paid' ? 'payments' : 'purchases'} in A to know the baseline.`
          : enough
            ? `Planned sample reached (${neededPerVariant} per group): the p-value can be read now.`
            : `Do not call it yet: ${minVisitors} of ~${neededPerVariant} visitors per group needed to detect a ${Math.round(exp.mde * 100)}% lift (estimated from A so far).`}
      </p>
    </div>
  );
}

/** The one start / pause button of a test: what it does depends on the status. */
export function StartPauseButton({ test, busy, onAction }: { test: Pick<ExperimentSummary, 'name' | 'status'>; busy: boolean; onAction: (a: 'start' | 'pause') => void }) {
  if (test.status === 'ended') return null; // final: the test's page shows what it ships
  return test.status === 'running' ? (
    <button className="btn" disabled={busy} onClick={() => onAction('pause')} aria-label={`Pause ${test.name}`}>
      ❚❚ Pause
    </button>
  ) : (
    <button className="btn btn-primary" disabled={busy} onClick={() => onAction('start')} aria-label={`${test.status === 'draft' ? 'Start' : 'Resume'} ${test.name}`}>
      ▶ {test.status === 'draft' ? 'Start' : 'Resume'}
    </button>
  );
}
