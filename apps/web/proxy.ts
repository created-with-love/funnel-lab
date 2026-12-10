import { NextResponse, type NextRequest } from 'next/server';

/**
 * Cheap gate for the admin area: no session cookie → straight to the login page, without rendering anything.
 * The API still checks the session on every request; this only saves a round trip and a flash of empty UI.
 */
export function proxy(request: NextRequest) {
  if (!request.cookies.has('fl_session')) {
    const url = new URL('/admin/login', request.url);
    url.searchParams.set('next', request.nextUrl.pathname);
    return NextResponse.redirect(url);
  }
  return NextResponse.next();
}

export const config = { matcher: ['/admin', '/admin/((?!login|verify).*)'] };
