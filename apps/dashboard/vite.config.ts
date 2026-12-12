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
      // The gateway's DNS-rebinding guard accepts its own origin; the browser's Origin is the
      // dashboard's. Rewriting it keeps the CSRF check meaningful without widening the allowlist.
      request.setHeader('origin', new URL(gateway).origin);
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
  plugins: [react(), tailwindcss(), dashboardFallback(), repoVersion()],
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
