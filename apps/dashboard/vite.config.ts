import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { type Connect, defineConfig, type Plugin, type ProxyOptions } from 'vite';

/**
 * The dashboard is one React Router mounted at `/dashboard`.
 *
 * It is the v4 frontend, lifted: the pages, components, stylesheet and provider catalogue are the
 * ones the operator already knows. The only v5 additions are the gateway proxy (which attaches the
 * per-launch dashboard token, as v4's Vite server did) and the local alias that replaces v4's
 * `@omnihilbras/kernel-api/public` import.
 */
const here = import.meta.dirname;
const dashboardPrefix = '/dashboard';

/** Where the v5 gateway is. The dashboard itself stays same-origin, so the proxy is the only hop. */
const gateway = process.env.OMNIHILBRAS_GATEWAY_URL ?? 'http://127.0.0.1:20238';

/**
 * The per-launch token the gateway publishes.
 *
 * v4's dev server read the same file; a browser has no way to authenticate to the gateway without
 * it, and the token must not be compiled into the bundle. Read at request time, not at build time,
 * because the gateway rotates it when it restarts.
 */
const tokenFile = process.env.OMNIHILBRAS_DASHBOARD_TOKEN_FILE ?? resolve(here, '../../.data/dev/dashboard-token');

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

const DEV_CSP =
  "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self' ws://localhost:* ws://127.0.0.1:* http://localhost:* http://127.0.0.1:*; object-src 'none'; base-uri 'none'; frame-ancestors 'none'";

function hostnameOf(hostHeader: string | undefined): string {
  if (!hostHeader) return '';
  const value = hostHeader.trim();
  if (value.startsWith('[')) return value.slice(0, value.indexOf(']') + 1);
  return value.split(':')[0].toLowerCase();
}

/**
 * True when the request comes from the dashboard page this server serves.
 *
 * The proxy attaches the owner token, so it must not answer another origin. Absent Origin is
 * allowed (top-level navigation and same-origin GETs omit it); a browser-marked cross-site or
 * same-site request — including another port on localhost — is refused.
 */
function isSameOrigin(request: Connect.IncomingMessage): boolean {
  const host = request.headers.host ?? '';
  if (!LOOPBACK_HOSTS.has(hostnameOf(host))) return false;
  const site = request.headers['sec-fetch-site'];
  if (site !== undefined && site !== 'same-origin' && site !== 'none') return false;
  const origin = request.headers.origin;
  if (origin === undefined) return true;
  if (origin === 'null') return false;
  try {
    return new URL(origin).host.toLowerCase() === host.toLowerCase();
  } catch {
    return false;
  }
}

/**
 * Guard the proxied and shell paths before Vite's proxy middleware runs.
 *
 * Without it any web page could submit a cross-site form to `/v1/*` and have the dev proxy attach
 * the owner dashboard token and rewrite Origin, which is exactly the CSRF the gateway's allowlist
 * cannot see.
 */
function proxyGuard(): Plugin {
  const guard: Connect.NextHandleFunction = (request, response, next) => {
    response.setHeader('x-content-type-options', 'nosniff');
    response.setHeader('x-frame-options', 'DENY');
    response.setHeader('content-security-policy', DEV_CSP);
    const path = request.url ?? '';
    const proxied = path.startsWith('/v1/') || path === '/health' || path === '/metrics';
    // The token is only attached to the proxied routes; the shell is static and a legitimate
    // top-level navigation to it must not be refused (XFO stops it being framed).
    if (proxied && !isSameOrigin(request)) {
      response.statusCode = 403;
      response.setHeader('content-type', 'text/plain; charset=utf-8');
      response.end('This dashboard only answers same-origin requests.');
      return;
    }
    next();
  };
  return {
    name: 'omnihilbras-proxy-guard',
    configureServer(server) {
      server.middlewares.use(guard);
    },
    configurePreviewServer(server) {
      server.middlewares.use(guard);
    },
  };
}

function dashboardToken(): string {
  if (process.env.OMNIHILBRAS_DASHBOARD_TOKEN) return process.env.OMNIHILBRAS_DASHBOARD_TOKEN;
  try {
    return readFileSync(tokenFile, 'utf8').trim();
  } catch {
    return '';
  }
}

const proxy: ProxyOptions = {
  target: gateway,
  changeOrigin: true,
  configure(server) {
    server.on('proxyReq', (request) => {
      const token = dashboardToken();
      if (token) request.setHeader('x-omnihilbras-dashboard-token', token);
      // proxyGuard proved the caller's Origin is this dashboard's own origin; a foreign one never
      // reaches this line. The gateway's allowlist accepts its own origin for custom dev ports.
      if (request.getHeader('origin')) request.setHeader('origin', new URL(gateway).origin);
    });
  },
};

/** Serve the dashboard shell for every `/dashboard` path; the SPA reads the real pathname. */
function dashboardFallback(): Plugin {
  const rewrite: Connect.NextHandleFunction = (request, _response, next) => {
    const [path = ''] = (request.url ?? '').split('?');
    if (path === dashboardPrefix || path.startsWith(`${dashboardPrefix}/`)) {
      request.url = '/dashboard.html';
    }
    next();
  };
  return {
    name: 'omnihilbras-dashboard-fallback',
    configureServer(server) {
      server.middlewares.use(rewrite);
    },
    configurePreviewServer(server) {
      server.middlewares.use(rewrite);
    },
  };
}

/** The checkout version, for the sidebar's update notice. */
function repoVersion(): Plugin {
  return {
    name: 'omnihilbras-repo-version',
    resolveId(id) {
      if (id === 'virtual:omnihilbras-version') return '\0virtual:omnihilbras-version';
      return null;
    },
    load(id) {
      if (id !== '\0virtual:omnihilbras-version') return null;
      const manifest = JSON.parse(readFileSync(join(here, 'package.json'), 'utf8')) as { version?: string };
      return `export const version = ${JSON.stringify(manifest.version ?? '0.0.0')};`;
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), dashboardFallback(), proxyGuard(), repoVersion()],
  resolve: {
    alias: {
      '@omnihilbras/kernel-api/public': resolve(here, 'src/lib/kernel-public/index.ts'),
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    rollupOptions: {
      input: resolve(here, 'dashboard.html'),
    },
  },
  server: {
    port: Number(process.env.OMNIHILBRAS_DASHBOARD_PORT ?? 20337),
    strictPort: true,
    proxy: {
      '/v1': proxy,
      '/health': proxy,
      '/metrics': proxy,
    },
  },
  preview: {
    port: Number(process.env.OMNIHILBRAS_DASHBOARD_PORT ?? 20337),
    strictPort: true,
    proxy: {
      '/v1': proxy,
      '/health': proxy,
      '/metrics': proxy,
    },
  },
});
