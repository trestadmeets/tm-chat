import type { NextConfig } from 'next';

const API_URL = process.env.API_URL ?? 'http://127.0.0.1:4000';
const MATRIX_URL = process.env.MATRIX_INTERNAL_URL ?? 'http://127.0.0.1:8008';

const config: NextConfig = {
  poweredByHeader: false,
  // Matrix använder adresser som slutar med snedstreck (t.ex. /pushrules/). De ska skickas vidare oförändrade.
  skipTrailingSlashRedirect: true,
  // Chattens synk väntar upp till 30 s på nya händelser. I produktion sköter Caddy detta.
  experimental: { proxyTimeout: 120_000 },
  reactStrictMode: true,
  transpilePackages: ['@tm/shared'],
  // I utveckling skickas /api/* vidare till Fastify. I produktion gör Caddy detsamma.
  async rewrites() {
    // Chatten: bara klient-API:t släpps igenom. Synapses adminvägar (/_synapse) nås aldrig utifrån.
    return [
      { source: '/api/:path*', destination: `${API_URL}/:path*` },
      { source: '/_matrix/client/:path*/', destination: `${MATRIX_URL}/_matrix/client/:path*/` },
      { source: '/_matrix/client/:path*', destination: `${MATRIX_URL}/_matrix/client/:path*` },
      // Uppladdning av (redan krypterade) bilagor. Nedladdning går via /_matrix/client/v1/media.
      { source: '/_matrix/media/v3/upload', destination: `${MATRIX_URL}/_matrix/media/v3/upload` },
    ];
  },
  async headers() {
    return [{
      // Service workern ska alltid hämtas på nytt, så att en ny version tas i bruk direkt.
      source: '/sw.js',
      headers: [{ key: 'Cache-Control', value: 'no-cache' }, { key: 'Content-Type', value: 'application/javascript; charset=utf-8' }],
    }, {
      source: '/:path*',
      headers: [
        { key: 'X-Content-Type-Options', value: 'nosniff' },
        { key: 'Referrer-Policy', value: 'same-origin' },
        { key: 'X-Frame-Options', value: 'DENY' },
        { key: 'Permissions-Policy', value: 'camera=(self), microphone=(), geolocation=()' },
      ],
    }];
  },
};
export default config;
