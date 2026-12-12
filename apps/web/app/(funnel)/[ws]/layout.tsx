import type { ReactNode } from 'react';

/** Workspaces of personal demo sandboxes (see AuthService.sandboxSession): anyone can make one and publish in it. */
const isSandbox = (ws: string) => ws.startsWith('try-');

/**
 * A sandbox funnel was written by an anonymous visitor, not by us: say so on every page of it, so nobody takes it for
 * a real offer (it is also never indexed).
 */
export default async function WorkspaceLayout({ children, params }: { children: ReactNode; params: Promise<{ ws: string }> }) {
  const { ws } = await params;
  return (
    <>
      {isSandbox(ws) && (
        <p role="note" style={{ margin: 0, padding: '8px 16px', background: '#fff4e5', color: '#6b4300', fontSize: 14, textAlign: 'center' }}>
          Demo sandbox made by a visitor of Funnel Lab. Not a real offer: don’t enter personal details. Payments are simulated.
        </p>
      )}
      {children}
    </>
  );
}
