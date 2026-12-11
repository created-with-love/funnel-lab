'use client';

import { useDailyStats } from '@/lib/queries';

const H = 64;

/**
 * Visitors per day, last 14 days, as one bar series (one measure, one axis). Hover a bar for the day's numbers;
 * the same numbers are in the table below for screen readers and exact reading.
 */
export function DailyTrend({ ws, id, live }: { ws: string; id: string; live: boolean }) {
  const { data } = useDailyStats(ws, id, live);
  if (!live || !data || data.every((d) => d.visitors === 0)) return null;
  const max = Math.max(...data.map((d) => d.visitors), 1);
  const w = 100 / data.length;
  const label = (d: (typeof data)[number]) => `${d.day}: ${d.visitors} visitors, ${d.paywallViews} saw the paywall, ${d.purchases} subscribed`;
  return (
    <div className="stack" style={{ gap: 6 }}>
      <p className="muted small" style={{ margin: 0 }}>Visitors per day · 14 days (max {max})</p>
      <svg viewBox={`0 0 100 ${H}`} preserveAspectRatio="none" width="100%" height={H} role="img" aria-label="Visitors per day, see the table below">
        <line x1="0" x2="100" y1={H - 0.5} y2={H - 0.5} stroke="var(--border)" strokeWidth="1" vectorEffect="non-scaling-stroke" />
        {data.map((d, i) => {
          const h = (d.visitors / max) * (H - 4);
          return (
            <g key={d.day}>
              <title>{label(d)}</title>
              {/* Full-height hit area: easy to hover even on a zero day. */}
              <rect x={i * w} y={0} width={w} height={H} fill="transparent" />
              {h > 0 && <rect x={i * w + w * 0.15} y={H - h} width={w * 0.7} height={h} rx="0.8" fill="var(--primary)" />}
            </g>
          );
        })}
      </svg>
      <details className="small">
        <summary className="muted">Table</summary>
        <table style={{ width: '100%' }}>
          <thead>
            <tr className="muted" style={{ textAlign: 'left' }}><th>Day</th><th>Visitors</th><th>Paywall</th><th>Subscribed</th></tr>
          </thead>
          <tbody>
            {data.map((d) => (
              <tr key={d.day}><td>{d.day}</td><td>{d.visitors}</td><td>{d.paywallViews}</td><td>{d.purchases}</td></tr>
            ))}
          </tbody>
        </table>
      </details>
    </div>
  );
}
