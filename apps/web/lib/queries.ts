'use client';

import type { FunnelDetail, FunnelStats, FunnelSummary, Me } from '@funnel-lab/contracts';
import { useQuery } from '@tanstack/react-query';
import { api } from './api';

export const keys = {
  me: ['me'] as const,
  funnels: (ws: string) => ['workspaces', ws, 'funnels'] as const,
  funnel: (ws: string, id: string) => ['workspaces', ws, 'funnels', id] as const,
};

export const useMe = () => useQuery({ queryKey: keys.me, queryFn: () => api<Me>('/me') });
export const useFunnels = (ws: string) => useQuery({ queryKey: keys.funnels(ws), queryFn: () => api<FunnelSummary[]>(`/workspaces/${ws}/funnels`) });
/** Visitors per step of the live version. Refreshed every 30 s while the editor is open. */
export const useFunnelStats = (ws: string, id: string, enabled: boolean) =>
  useQuery({
    queryKey: [...keys.funnel(ws, id), 'stats'] as const,
    queryFn: () => api<FunnelStats>(`/workspaces/${ws}/funnels/${id}/stats`),
    enabled,
    refetchInterval: 30_000,
  });

export const useFunnel = (ws: string, id: string) =>
  useQuery({ queryKey: keys.funnel(ws, id), queryFn: () => api<FunnelDetail>(`/workspaces/${ws}/funnels/${id}`) });

/** The workspace from the URL, with the signed-in user's role in it. */
export function useWorkspace(ws: string) {
  const me = useMe();
  const workspace = me.data?.workspaces.find((w) => w.slug === ws);
  return { ...me, workspace, canEdit: !!workspace && workspace.role === 'owner' && !workspace.readOnly };
}
