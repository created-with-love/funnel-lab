import { Inject, Injectable } from '@nestjs/common';
import { ENV, type Env } from '../config/env';

/** Next.js cache tag of a funnel's entry page (apps/web/lib/public-api.ts uses the same format). */

/**
 * Tells the web app to re-render a funnel's entry page (`revalidateTag`). Without a secret configured
 * (local dev, tests) it does nothing and the page falls back to its 60 s time-based revalidation.
 */
@Injectable()
export class WebRevalidator {
  constructor(@Inject(ENV) private readonly env: Env) {}

  async revalidate(tag: string): Promise<void> {
    if (!this.env.REVALIDATE_SECRET) return;
    const res = await fetch(new URL('/internal/revalidate', this.env.APP_URL), {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.env.REVALIDATE_SECRET}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ tag }),
      signal: AbortSignal.timeout(5000),
    });
    // Throwing makes BullMQ retry the job with backoff (both steps of it are idempotent).
    if (!res.ok) throw new Error(`Revalidation of ${tag} failed: HTTP ${res.status}`);
  }
}
