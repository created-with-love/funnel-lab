'use client';

import { useFunnelStats } from '@/lib/queries';
import { DailyTrend } from './daily-trend';

/** Unique visitors per step of the live version (last 7 days): where people drop off. */
export function FunnelStatsCard({ ws, id, live }: { ws: string; id: string; live: boolean }) {
  const { data, error } = useFunnelStats(ws, id, live);
  if (!live) return null;
  const first = data?.steps[0]?.views ?? 0;
  return (
    <div className="card stack">
      <h3>Visitors · last 7 days{data?.version ? ` · v${data.version}` : ''}</h3>
      {error && <p className="error small">{error.message}</p>}
      {data && data.visitors === 0 && <p className="muted small">No visits yet. Open the live funnel to see the numbers move.</p>}
      {data && data.visitors > 0 && (
        <table className="small" style={{ width: '100%', borderCollapse: 'collapse' }}>
          <thead>
            <tr className="muted" style={{ textAlign: 'left' }}>
              <th>Step</th><th>Views</th><th>Done</th><th>Of start</th>
            </tr>
          </thead>
          <tbody>
            {data.steps.map((s) => (
              <tr key={s.stepId}>
                <td><code>{s.stepId}</code></td>
                <td>{s.views}</td>
                <td>{s.completes}</td>
                <td>{first ? `${Math.round((s.views / first) * 100)}%` : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <DailyTrend ws={ws} id={id} live={live} />
      {data && data.visitors > 0 && (
        <p className="muted small">
          {data.checkoutStarts} started checkout · <strong>{data.purchases} subscribed</strong> (confirmed by the payment provider,
          free trials included) · visitor
          numbers count only those who allowed analytics
        </p>
      )}
    </div>
  );
}
