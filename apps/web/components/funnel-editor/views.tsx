'use client';

import { useFunnelStats } from '@/lib/queries';
import styles from './funnel-editor.module.css';

/** How many visitors saw each step of the live version (last 7 days). Conversions live on the A/B test pages. */
export function ViewsCard({ ws, id, live }: { ws: string; id: string; live: boolean }) {
  const { data, error } = useFunnelStats(ws, id, live);
  if (!live) return null;
  const top = Math.max(1, ...(data?.steps.map((s) => s.views) ?? [0]));
  return (
    <div className="card stack">
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <h3 style={{ margin: 0 }}>Views · last 7 days</h3>
        {data && <span className="muted small">{data.visitors} visitors{data.version ? ` · v${data.version}` : ''}</span>}
      </div>
      {error && <p className="error small">{error.message}</p>}
      {data && data.visitors === 0 && <p className="muted small" style={{ margin: 0 }}>No visits yet. Open the live funnel to see the numbers move.</p>}
      {data && data.visitors > 0 && (
        <div className={styles.views}>
          {data.steps.map((s) => (
            <div key={s.stepId} className={styles.viewRow}>
              <div>
                <code className="small">{s.stepId}</code>
                <div className={styles.viewBar} style={{ width: `${(s.views / top) * 100}%` }} />
              </div>
              <span style={{ textAlign: 'right' }}>{s.views}</span>
            </div>
          ))}
        </div>
      )}
      <p className="muted small" style={{ margin: 0 }}>Only visitors who allowed analytics are counted.</p>
    </div>
  );
}
