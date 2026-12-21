import type { ReactNode } from 'react';

/**
 * Workspaces whose funnels Funnel Lab itself wrote. Every other workspace (a visitor's `try-*` sandbox, or a
 * self-registered `ws-*` account, confirmed or not) is someone else's content published on our domain.
 */
const OWN_WORKSPACES = new Set(['demo']);
const isThirdParty = (ws: string) => !OWN_WORKSPACES.has(ws);

/**
 * A funnel written by a visitor or a self-registered user, not by us: say so on every page of it, so nobody takes it
 * for a real offer (it is also never indexed).
 */
export default async function WorkspaceLayout({ children, params }: { children: ReactNode; params: Promise<{ ws: string }> }) {
  const { ws } = await params;
  return (
    <>
      {isThirdParty(ws) && (
        <p role="note" style={{ margin: 0, padding: '8px 16px', background: '#fff4e5', color: '#6b4300', fontSize: 14, textAlign: 'center' }}>
          Demo funnel made by a Funnel Lab user, not by Funnel Lab. Not a real offer: don’t enter personal details. Payments are simulated.
        </p>
      )}
      {children}
    </>
  );
}
