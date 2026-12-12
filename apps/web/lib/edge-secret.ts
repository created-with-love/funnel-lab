/**
 * Proof that a request to the API came through this app (docs/deploy.md → "Хто може звертатися до API").
 * The API trusts the client IP that Vercel put in X-Forwarded-For only on requests carrying this header; anything
 * else (a direct call to the API's public URL with a forged header) is refused, so per-IP rate limits cannot be dodged.
 * Server-only value: never in client bundles (no NEXT_PUBLIC_ prefix).
 */
export const EDGE_HEADER = 'x-edge-proxy-secret';

export const edgeHeaders = (): Record<string, string> => {
  const secret = process.env['EDGE_PROXY_SECRET'];
  return secret ? { [EDGE_HEADER]: secret } : {};
};
