'use client';

import type { DailyStats, Experiment, ExperimentSummary, FunnelDetail, FunnelReport, FunnelSummary, FunnelVersionSummary, Me } from '@funnel-lab/contracts';
import { useQuery } from '@tanstack/react-query';
import { api } from './api';

export const keys = {
  me: ['me'] as const,
  funnels: (ws: string) => ['workspaces', ws, 'funnels'] as const,
  funnel: (ws: string, id: string) => ['workspaces', ws, 'funnels', id] as const,
  experiments: (ws: string) => ['workspaces', ws, 'experiments'] as const,
};

export const useMe = () => useQuery({ queryKey: keys.me, queryFn: () => api<Me>('/me') });
export const useFunnels = (ws: string) => useQuery({ queryKey: keys.funnels(ws), queryFn: () => api<FunnelSummary[]>(`/workspaces/${ws}/funnels`) });
/** Drop-off over [from, to] from the daily rollup (refreshed by the worker every minute). */
export const useFunnelReport = (ws: string, id: string, from: string, to: string) =>
  useQuery({
    queryKey: [...keys.funnel(ws, id), 'report', from, to] as const,
    queryFn: () => api<FunnelReport>(`/workspaces/${ws}/funnels/${id}/report?from=${from}&to=${to}`),
    refetchInterval: 60_000,
    placeholderData: (previous) => previous, // a new range keeps the old numbers on screen until it loads
  });

/** Published versions, newest first. */
export const useFunnelVersions = (ws: string, id: string) =>
  useQuery({ queryKey: [...keys.funnel(ws, id), 'versions'] as const, queryFn: () => api<FunnelVersionSummary[]>(`/workspaces/${ws}/funnels/${id}/versions`) });

/** Visitors per day from the rollup (refreshed by the worker every minute). */
export const useDailyStats = (ws: string, id: string, enabled: boolean) =>
  useQuery({
    queryKey: [...keys.funnel(ws, id), 'daily'] as const,
    queryFn: () => api<DailyStats>(`/workspaces/${ws}/funnels/${id}/daily?days=14`),
    enabled,
    refetchInterval: 60_000,
  });

/** A/B tests of the workspace, with their status and participants. Refreshed every 30 s. */
export const useExperiments = (ws: string) =>
  useQuery({ queryKey: keys.experiments(ws), queryFn: () => api<ExperimentSummary[]>(`/workspaces/${ws}/experiments`), refetchInterval: 30_000 });

/**
 * Ids in admin URLs are UUIDs. A mangled one is checked before asking: the API would answer with a validation error
 * ("uuid is expected"), where the page should just say "not found".
 */
export const isUuid = (id: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);

/** One test with its results. Refreshed every 30 s while open. */
export const useExperiment = (ws: string, id: string) =>
  useQuery({ queryKey: [...keys.experiments(ws), id] as const, queryFn: () => api<Experiment>(`/workspaces/${ws}/experiments/${id}`), refetchInterval: 30_000, enabled: isUuid(id) });

export const useFunnel = (ws: string, id: string) =>
  useQuery({ queryKey: keys.funnel(ws, id), queryFn: () => api<FunnelDetail>(`/workspaces/${ws}/funnels/${id}`), enabled: isUuid(id) });

/** The workspace from the URL, with the signed-in user's role in it. */
export function useWorkspace(ws: string) {
  const me = useMe();
  const workspace = me.data?.workspaces.find((w) => w.slug === ws);
  return { ...me, workspace, canEdit: !!workspace && workspace.role === 'owner' && !workspace.readOnly };
}
