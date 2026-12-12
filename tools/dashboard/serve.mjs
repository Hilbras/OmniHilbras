import { existsSync, readFileSync, statSync } from 'node:fs';
import { createServer, request as httpRequest } from 'node:http';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Serves the built v5 dashboard and proxies the gateway.
 *
 * The dashboard is the v4 React frontend, lifted: it stays same-origin and calls `/v1`, and this
 * server is the one hop to the gateway. It attaches the per-launch dashboard token, so the browser
 * never holds it and the gateway can keep API-key enforcement on.
 *
 *   pnpm dashboard:build && pnpm dashboard:serve
 *
 * Environment:
 *   OMNIHILBRAS_GATEWAY_URL            default http://127.0.0.1:20238
 *   OMNIHILBRAS_DASHBOARD_PORT         default 20337
 *   OMNIHILBRAS_DASHBOARD_TOKEN        optional; otherwise the published token file is read
 *   OMNIHILBRAS_DASHBOARD_TOKEN_FILE   optional; default .data/dev/dashboard-token
 */
const here = fileURLToPath(new URL('.', import.meta.url));
const root = join(here, '../../apps/dashboard/dist');
const gateway = process.env.OMNIHILBRAS_GATEWAY_URL ?? 'http://127.0.0.1:20238';
const port = Number(process.env.OMNIHILBRAS_DASHBOARD_PORT ?? 20337);
const tokenFile = process.env.OMNIHILBRAS_DASHBOARD_TOKEN_FILE ?? join(here, '../../.data/dev/dashboard-token');

const types = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.json': 'application/json',
  '.woff2': 'font/woff2',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json',
  '.map': 'application/json',
};

function dashboardToken() {
  if (process.env.OMNIHILBRAS_DASHBOARD_TOKEN) return process.env.OMNIHILBRAS_DASHBOARD_TOKEN;
  try {
    return readFileSync(tokenFile, 'utf8').trim();
  } catch {
    return '';
  }
}

function proxy(request, response) {
  const upstream = new URL(gateway);
  const token = dashboardToken();
  const outgoing = httpRequest(
    {
      host: upstream.hostname,
      port: upstream.port,
      path: request.url,
      method: request.method,
      headers: {
        ...request.headers,
        // The gateway's CSRF guard accepts its own origin; the browser sends the dashboard's.
        origin: upstream.origin,
        ...(token ? { 'x-omnihilbras-dashboard-token': token } : {}),
      },
    },
    (reply) => {
      response.writeHead(reply.statusCode ?? 502, reply.headers);
      reply.pipe(response);
    },
  );
  outgoing.on('error', () => {
    response.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' });
    response.end(`The gateway at ${gateway} did not answer. Start it with: pnpm --filter @omnihilbras/gateway start`);
  });
  request.pipe(outgoing);
}

function shell(response) {
  const file = join(root, 'dashboard.html');
  if (!existsSync(file)) {
    response.writeHead(503, { 'content-type': 'text/plain; charset=utf-8' });
    response.end('The dashboard is not built. Run: pnpm dashboard:build');
    return;
  }
  response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
  response.end(readFileSync(file));
}

const server = createServer((request, response) => {
  const url = new URL(request.url ?? '/', 'http://x');

  if (url.pathname.startsWith('/v1/') || url.pathname === '/health' || url.pathname === '/metrics') {
    proxy(request, response);
    return;
  }

  if (url.pathname === '/' || url.pathname === '/index.html') {
    response.writeHead(302, { location: '/dashboard' });
    response.end();
    return;
  }

  if (url.pathname === '/dashboard' || url.pathname.startsWith('/dashboard/')) {
    shell(response);
    return;
  }

  const file = join(root, decodeURIComponent(url.pathname));
  if (!file.startsWith(root) || !existsSync(file) || statSync(file).isDirectory()) {
    response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    response.end('not found');
    return;
  }
  response.writeHead(200, {
    'content-type': types[extname(file).toLowerCase()] ?? 'application/octet-stream',
    'cache-control': extname(file) === '.html' ? 'no-store' : 'public, max-age=31536000, immutable',
  });
  response.end(readFileSync(file));
});

server.listen(port, '127.0.0.1', () => {
  console.log(`OmniHilbras dashboard  http://127.0.0.1:${port}/dashboard`);
  console.log(`Gateway proxy          ${gateway}`);
  console.log(
    `Token                  ${dashboardToken() ? 'published token' : 'none (gateway must allow local mode)'}`,
  );
});
