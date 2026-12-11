import { createHash, timingSafeEqual } from 'node:crypto';
import { revalidateTag } from 'next/cache';

/**
 * Called by the API worker after a publish (outbox job `funnel.published`) to re-render a funnel's pages.
 * Not under /api: that prefix is rewritten to the NestJS API.
 */
export async function POST(request: Request) {
  const secret = process.env['REVALIDATE_SECRET'];
  const given = request.headers.get('authorization')?.replace(/^Bearer /, '') ?? '';
  // Digests have a fixed length, so the comparison is constant-time and cannot throw on odd input.
  const digest = (v: string) => createHash('sha256').update(v).digest();
  if (!secret || !timingSafeEqual(digest(given), digest(secret))) {
    return new Response(null, { status: 404 }); // not configured or wrong secret: pretend the route does not exist
  }
  const body = (await request.json().catch(() => null)) as { tag?: unknown } | null;
  if (typeof body?.tag !== 'string' || !/^funnel:[a-z0-9-]+:[a-z0-9-]+$/.test(body.tag)) return new Response(null, { status: 400 });
  // expire: 0 — the next visitor waits for one fresh render (tens of ms) instead of seeing the old version.
  // Publishing is rare and authors check the result right away, so freshness wins over that one fast hit.
  revalidateTag(body.tag, { expire: 0 });
  return new Response(null, { status: 204 });
}
