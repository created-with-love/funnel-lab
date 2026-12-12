import 'server-only';
import type { PublicFunnel, Step } from '@funnel-lab/contracts';
import { funnelTag, nextStepId, stepProgress } from '@funnel-lab/contracts';
import { notFound } from 'next/navigation';
import { edgeHeaders } from './edge-secret';

const API_URL = process.env['API_URL'] ?? 'http://localhost:4000';

async function load(path: string, init: RequestInit): Promise<PublicFunnel> {
  const res = await fetch(`${API_URL}/v1/public/funnels/${path}`, { ...init, headers: edgeHeaders() });
  if (res.status === 404 || res.status === 400) notFound();
  if (!res.ok) throw new Error(`Funnel API answered ${res.status}`); // ISR keeps serving the last good page
  return (await res.json()) as PublicFunnel;
}

/**
 * Best effort, for pages that must render anyway (the thank-you page): null instead of 404 or an error, and at most
 * 3 s of waiting. A failure is not cached, so the next visit tries again.
 */
export async function tryGetLiveFunnel(ws: string, slug: string): Promise<PublicFunnel | null> {
  try {
    const res = await fetch(`${API_URL}/v1/public/funnels/${encodeURIComponent(ws)}/${encodeURIComponent(slug)}`, {
      headers: edgeHeaders(),
      next: { revalidate: 60, tags: [funnelTag(ws, slug)] },
      signal: AbortSignal.timeout(3000),
    });
    return res.ok ? ((await res.json()) as PublicFunnel) : null;
  } catch {
    return null;
  }
}

/** The live version: cached for 60 s and dropped right away when the worker reports a publish (revalidateTag). */
export const getLiveFunnel = (ws: string, slug: string) =>
  load(`${ws}/${slug}`, { next: { revalidate: 60, tags: [funnelTag(ws, slug)] } });

/**
 * A published version never changes, so its data is cached for good. The tag matters for 404s: a version that is
 * requested before it exists (a guessed URL, a prefetch racing a publish) must not stay "not found" once published.
 */
export const getFunnelVersion = (ws: string, slug: string, version: number) =>
  load(`${ws}/${slug}/versions/${version}`, { cache: 'force-cache', next: { tags: [funnelTag(ws, slug)] } });

export const stepUrl = (f: Pick<PublicFunnel, 'workspace' | 'slug' | 'version'>, stepId: string) =>
  `/${f.workspace}/${f.slug}/v/${f.version}/${stepId}`;

/** Everything the client island needs for one step, computed on the server so the browser ships no zod and no graph logic. */
export function stepProps(funnel: PublicFunnel, stepId: string) {
  const { config } = funnel;
  const index = config.steps.findIndex((s) => s.id === stepId);
  const step = config.steps[index];
  if (!step) notFound();

  // Where each answer leads, in route order (the first matching route wins), plus the default.
  const byOption = config.routes.filter((r) => r.from === step.id && r.when).map((r) => ({ optionId: r.when!.optionId, to: r.to }));
  const fallback = nextStepId(config, step.id);
  const candidates = [...new Set([...byOption.map((r) => r.to), ...(fallback ? [fallback] : [])])];
  const byId = new Map(config.steps.map((s) => [s.id, s]));

  return {
    funnel: { id: funnel.funnelId, workspace: funnel.workspace, slug: funnel.slug, version: funnel.version, theme: config.theme },
    step,
    isFirst: index === 0,
    // From the graph, not the list position: visitors follow routes, and the list order is only the editor's.
    // O(steps + routes) on a ≤ 40-step config, on a page rendered once per version: not worth a cache.
    progress: stepProgress(config).get(step.id) ?? 1,
    next: { byOption, fallback },
    // Prefetched while the visitor reads the current step: the next page's data and its image.
    prefetch: {
      urls: candidates.map((id) => stepUrl(funnel, id)),
      images: candidates.flatMap((id) => {
        const s = byId.get(id);
        return s?.type === 'info' && s.image ? [s.image] : [];
      }),
    },
    // The paywall uses the email the visitor gave earlier (it stays in their tab until checkout).
    emailStepId: config.steps.find((s) => s.type === 'email')?.id,
    // The paywall repeats the visitor's answers back: labels of every choice step.
    answerLabels:
      step.type === 'paywall'
        ? Object.fromEntries(
            config.steps
              .filter((s): s is Extract<Step, { type: 'single' | 'multi' }> => s.type === 'single' || s.type === 'multi')
              .map((s) => [s.id, Object.fromEntries(s.options.map((o) => [o.id, o.label]))]),
          )
        : {},
  };
}
export type StepProps = ReturnType<typeof stepProps>;
