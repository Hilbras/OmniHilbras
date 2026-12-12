import { existsSync, readFileSync, statSync } from 'node:fs';
import { createServer, request as httpRequest } from 'node:http';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Serves the v4 frontend that ships with this workspace.
 *
 * It is the original v4 build (assets + dashboard.html), not a reimplementation: every route is the
 * frontend the operator already knows. The only change is one injected line naming the gateway, so
 * the same pages call the v5 gateway (through this server's /v1 and /health proxy).
 */
const here = fileURLToPath(new URL('.', import.meta.url));
const root = join(here, '../../apps/dashboard/dist');
const gateway = process.env.OMNIHILBRAS_GATEWAY_URL ?? 'http://127.0.0.1:20138';
const port = Number(process.env.OMNIHILBRAS_UI_PORT ?? 20137);
const injection = '<script>window.__OMNIHILBRAS_GATEWAY_URL__=window.location.origin;</script>';
const types = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json',
  '.woff2': 'font/woff2',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json',
};

function dashboardToken() {
  if (process.env.OMNIHILBRAS_DASHBOARD_TOKEN) return process.env.OMNIHILBRAS_DASHBOARD_TOKEN;
  try {
    return readFileSync(join(here, '../../.data/dev/dashboard-token'), 'utf8').trim();
  } catch {
    return '';
  }
}

function handler(request, response) {
  const url = new URL(request.url, 'http://x');
  if (url.pathname.startsWith('/v1/') || url.pathname === '/health' || url.pathname === '/metrics') {
    const upstream = new URL(gateway);
    const token = dashboardToken();
    const proxy = httpRequest(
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
    proxy.on('error', () => {
      response.writeHead(502);
      response.end('bad gateway');
    });
    request.pipe(proxy);
    return;
  }
  if (url.pathname === '/' || url.pathname === '/index.html') {
    response.writeHead(302, { location: '/dashboard' });
    response.end();
    return;
  }
  let file = join(root, decodeURIComponent(url.pathname));
  if ((url.pathname === '/dashboard' || url.pathname.startsWith('/dashboard/')) && !extname(url.pathname)) {
    file = join(root, 'dashboard.html');
  }
  if (!existsSync(file) || statSync(file).isDirectory()) {
    response.writeHead(404);
    response.end('not found');
    return;
  }
  if (extname(file) === '.html') {
    const html = readFileSync(file, 'utf8').replace('</head>', `${injection}</head>`);
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(html);
    return;
  }
  response.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream' });
  response.end(readFileSync(file));
}

createServer(handler).listen(port, '127.0.0.1', () => {
  console.log(`v4 frontend on http://127.0.0.1:${port}/dashboard (proxying /v1 to ${gateway})`);
});
