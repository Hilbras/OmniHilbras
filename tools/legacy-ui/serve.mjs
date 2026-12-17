import { existsSync, readFileSync, statSync } from 'node:fs';
import { createServer, request as httpRequest } from 'node:http';
import { extname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Serves the v4 frontend that ships with this workspace.
 *
 * It is the original v4 build (assets + dashboard.html), not a reimplementation: every route is the
 * frontend the operator already knows. The only change is one injected line naming the gateway, so
 * the same pages call the v5 gateway (through this server's /v1 and /health proxy).
 *
 * The proxy attaches the owner token, so it answers same-origin requests only: the Host must be
 * loopback and an Origin, when present, must name this server. This is the same rule as the v5
 * dashboard server; without it any web page could use the proxy as an owner client.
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

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

const SECURITY_HEADERS = {
  // This shell injects one inline script, so script-src must allow it; nothing else is relaxed.
  'content-security-policy':
    "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
  'x-frame-options': 'DENY',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
};

function hostnameOf(hostHeader) {
  if (!hostHeader) return '';
  const value = hostHeader.trim();
  if (value.startsWith('[')) return value.slice(0, value.indexOf(']') + 1);
  return value.split(':')[0].toLowerCase();
}

function isSameOrigin(request) {
  const host = request.headers.host ?? '';
  if (!LOOPBACK_HOSTS.has(hostnameOf(host))) return false;
  const site = request.headers['sec-fetch-site'];
  if (site !== undefined && site !== 'same-origin' && site !== 'none') return false;
  const origin = request.headers.origin;
  if (origin === undefined) return true;
  if (origin === 'null') return false;
  let parsed;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
  return parsed.host.toLowerCase() === host.toLowerCase();
}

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
    // Only this branch attaches the owner token; the shell is static and safe to navigate to.
    if (!isSameOrigin(request)) {
      response.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' });
      response.end('This dashboard only answers same-origin requests.');
      return;
    }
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
          // isSameOrigin proved this Origin is this page's own origin; a foreign one never reaches
          // here. Rewriting keeps the gateway's allowlist from needing every custom dev port.
          ...(request.headers.origin ? { origin: upstream.origin } : {}),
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
    response.writeHead(302, { location: '/dashboard', ...SECURITY_HEADERS });
    response.end();
    return;
  }
  let pathname;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    response.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' });
    response.end('bad request');
    return;
  }
  let file = resolve(join(root, pathname));
  const rel = relative(root, file);
  if (!rel || rel.startsWith('..')) {
    response.writeHead(404);
    response.end('not found');
    return;
  }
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
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', ...SECURITY_HEADERS });
    response.end(html);
    return;
  }
  response.writeHead(200, {
    'content-type': types[extname(file)] ?? 'application/octet-stream',
    ...SECURITY_HEADERS,
  });
  response.end(readFileSync(file));
}

createServer(handler).listen(port, '127.0.0.1', () => {
  console.log(`v4 frontend on http://127.0.0.1:${port}/dashboard (proxying /v1 to ${gateway})`);
});
