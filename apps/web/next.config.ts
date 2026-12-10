import type { NextConfig } from 'next';

const API_URL = process.env['API_URL'] ?? 'http://localhost:4000';

const config: NextConfig = {
  // The browser only talks to this origin: /api/* is proxied to the NestJS API.
  // Same origin means the session cookie is first-party and no CORS is needed (ADR-007).
  async rewrites() {
    return [{ source: '/api/:path*', destination: `${API_URL}/v1/:path*` }];
  },
  poweredByHeader: false,
};

export default config;
