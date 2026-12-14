import { NextResponse, type NextRequest } from 'next/server';
import { EDGE_HEADER, edgeHeaders } from './lib/edge-secret';

const COUNTRY_HEADER = 'x-visitor-country';

/**
 * Runs before routing and rewrites:
 * - `/api/*` and `/e` (proxied to the NestJS API): stamps the edge secret, overwriting anything the browser sent, so the
 *   API can tell requests that came through this app from direct calls to its public URL; adds the visitor's country.
 * - Admin pages: no session cookie → straight to the login page, without rendering anything. The API still checks the
 *   session on every request; this only saves a round trip and a flash of empty UI.
 */
export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  if (pathname === '/e' || pathname.startsWith('/api/')) {
    const headers = new Headers(request.headers);
    headers.delete(EDGE_HEADER);
    for (const [key, value] of Object.entries(edgeHeaders())) headers.set(key, value);
    // The visitor's country for A/B test conditions, from the platform's geo lookup (Vercel). Whatever the browser
    // sent under this name is replaced; without a lookup (local runs) there is no country.
    headers.delete(COUNTRY_HEADER);
    const country = request.headers.get('x-vercel-ip-country');
    if (country && /^[A-Z]{2}$/.test(country)) headers.set(COUNTRY_HEADER, country);
    return NextResponse.next({ request: { headers } });
  }
  if (!request.cookies.has('fl_session')) {
    const url = new URL('/admin/login', request.url);
    url.searchParams.set('next', pathname);
    return NextResponse.redirect(url);
  }
  return NextResponse.next();
}

export const config = { matcher: ['/admin', '/admin/((?!login|verify|register).*)', '/api/:path*', '/e'] };
