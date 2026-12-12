import { describe, expect, it } from 'vitest';
import { FUNNEL_TEMPLATES, FunnelConfig, validateFunnelGraph } from '../src';

describe('templates', () => {
  it('every template can be published as it is', () => {
    for (const draft of Object.values(FUNNEL_TEMPLATES)) {
      expect(FunnelConfig.safeParse(draft).success).toBe(true);
      expect(validateFunnelGraph(draft)).toEqual([]);
    }
  });
});
