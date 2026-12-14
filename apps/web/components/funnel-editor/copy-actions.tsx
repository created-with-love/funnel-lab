'use client';

import type { Experiment, FunnelDetail } from '@funnel-lab/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api } from '@/lib/api';
import { keys } from '@/lib/queries';

/**
 * Copies of this funnel. "Create A/B variant" is the usual start of a test: a copy (same first step, so it can join
 * a test with this funnel) and a draft test "this funnel vs the copy", 50/50; the copy opens for editing. The copy
 * takes the live version (the saved draft if never published), so unsaved edits do not come along.
 */
export function CopyActions({ ws, funnel, dirty }: { ws: string; funnel: FunnelDetail; dirty: boolean }) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const copy = useMutation({
    mutationFn: async (variant: boolean) => {
      const created = await api<FunnelDetail>(`/workspaces/${ws}/funnels/${funnel.id}/duplicate`, { method: 'POST', body: { as: variant ? 'variant' : 'copy' } });
      let failedTest: string | null = null;
      if (variant) {
        // The copy exists already: a failed test still opens it, and the message says what is missing.
        await api<Experiment>(`/workspaces/${ws}/experiments`, {
          method: 'POST',
          body: {
            name: `${funnel.name.slice(0, 66)} vs variant`,
            traffic: 100,
            variants: [
              { key: 'A', funnelId: funnel.id, weight: 50 },
              { key: 'B', funnelId: created.id, weight: 50 },
            ],
            conditions: [],
          },
        }).catch((err: Error) => {
          failedTest = `The copy was created, but the test was not: ${err.message}`;
        });
      }
      return { created, failedTest };
    },
    onSuccess: ({ created, failedTest }) => {
      void queryClient.invalidateQueries({ queryKey: keys.funnels(ws) });
      void queryClient.invalidateQueries({ queryKey: keys.experiments(ws) });
      if (failedTest) alert(failedTest);
      router.push(`/admin/${ws}/funnels/${created.id}`);
    },
    onError: (err) => setError(err.message),
  });
  const title = dirty ? 'Save the draft first' : undefined;
  return (
    <>
      <button className="btn" disabled={dirty || copy.isPending} title={title} onClick={() => copy.mutate(false)}>
        Duplicate
      </button>
      <button className="btn" disabled={dirty || copy.isPending} title={title ?? 'A copy of this funnel and a draft A/B test between the two'} onClick={() => copy.mutate(true)}>
        {copy.isPending ? 'Copying…' : 'Create A/B variant'}
      </button>
      {error && <span className="error small" role="alert">{error}</span>}
    </>
  );
}
