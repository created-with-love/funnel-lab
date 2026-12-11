import { describe, expect, it } from 'vitest';
import { CreateFunnelRequest, FunnelDraft, UpdateFunnelRequest, fitnessQuizTemplate, safeString, type FunnelDraft as Draft } from '../src';

const clone = (): Draft => structuredClone(fitnessQuizTemplate);
const withImage = (image: string) => {
  const c = clone() as unknown as { steps: Record<string, unknown>[] };
  c.steps[1]!['image'] = image;
  return c;
};

describe('strings Postgres cannot store', () => {
  it('rejects NUL and lone surrogates, keeps emoji and other scripts', () => {
    const s = safeString(100);
    expect(s.safeParse('a\u0000b').success).toBe(false);
    expect(s.safeParse('a\ud800b').success).toBe(false);
    expect(s.safeParse('Привіт 😀 日本語').success).toBe(true);
  });

  it('applies to names and to every text field inside a draft', () => {
    expect(CreateFunnelRequest.safeParse({ name: 'a\u0000b', slug: 'ab' }).success).toBe(false);
    const c = clone();
    c.steps[0]!.title = 'Goal\u0000';
    expect(FunnelDraft.safeParse(c).success).toBe(false);
  });
});

describe('funnel requests', () => {
  it('keeps revision inside the Postgres integer range', () => {
    expect(UpdateFunnelRequest.safeParse({ name: 'x', revision: 2_147_483_647 }).success).toBe(true);
    expect(UpdateFunnelRequest.safeParse({ name: 'x', revision: 2_147_483_648 }).success).toBe(false);
  });

  it('refuses an update with nothing to change', () => {
    expect(UpdateFunnelRequest.safeParse({ revision: 0 }).success).toBe(false);
  });

  it('trims names and rejects blank ones', () => {
    expect(CreateFunnelRequest.parse({ name: '  Quiz  ', slug: 'quiz' }).name).toBe('Quiz');
    expect(CreateFunnelRequest.safeParse({ name: '   ', slug: 'quiz' }).success).toBe(false);
  });

  it('accepts only clean slugs: no leading, trailing or double dashes', () => {
    for (const slug of ['ab-', '-ab', 'a--b', 'AB', 'a b']) {
      expect(CreateFunnelRequest.safeParse({ name: 'x', slug }).success, slug).toBe(false);
    }
    expect(CreateFunnelRequest.safeParse({ name: 'x', slug: 'yoga-quiz-2' }).success).toBe(true);
  });
});

describe('step images', () => {
  it('accept https URLs only', () => {
    expect(FunnelDraft.safeParse(withImage('https://cdn.example.com/a.png')).success).toBe(true);
    for (const url of ['javascript:alert(1)', 'data:text/html,<script>alert(1)</script>', 'http://example.com/a.png']) {
      expect(FunnelDraft.safeParse(withImage(url)).success, url).toBe(false);
    }
  });
});
