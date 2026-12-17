import { existsSync, readFileSync, statSync } from 'node:fs';
import { createServer, request as httpRequest } from 'node:http';
import { extname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Serves the built v5 dashboard and proxies the gateway.
 *
 * The dashboard is the v4 React frontend, lifted: it stays same-origin and calls `/v1`, and this
 * server is the one hop to the gateway. It attaches the per-launch dashboard token, so the browser
 * never holds it and the gateway can keep API-key enforcement on.
 *
 * Because it attaches an owner credential, this server is same-origin only. It refuses a request
 * whose Host is not loopback, whose Origin/Referer is not the page it served, or that a browser
 * marked as cross-site/same-site. That check is what stops a foreign page from using the proxy as
 * an authenticated owner client (the gateway's Origin allowlist cannot see a proxy-forged origin).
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

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

const SECURITY_HEADERS = {
  'content-security-policy':
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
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

function isLoopbackHost(hostHeader) {
  return LOOPBACK_HOSTS.has(hostnameOf(hostHeader));
}

/**
 * True when the request comes from the dashboard page this server served.
 *
 * Absent Origin is allowed: top-level navigations and same-origin GETs do not carry one. A
 * browser that marks the request cross-site or same-site is refused even if it forged nothing —
 * `same-site` covers another port on localhost, which is a different origin and not this page.
 */
function isSameOrigin(request) {
  const host = request.headers.host ?? '';
  if (!isLoopbackHost(host)) return false;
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
        // The caller's Origin was checked to be this dashboard's own origin above, and the gateway
        // accepts its own origin without widening the allowlist for custom dashboard ports. A
        // foreign Origin never reaches this line.
        ...(request.headers.origin ? { origin: upstream.origin } : {}),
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
  response.writeHead(200, {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-store',
    ...SECURITY_HEADERS,
  });
  response.end(readFileSync(file));
}

function forbidden(response) {
  response.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' });
  response.end('This dashboard only answers same-origin requests.');
}

const server = createServer((request, response) => {
  const url = new URL(request.url ?? '/', 'http://x');
  const proxied = url.pathname.startsWith('/v1/') || url.pathname === '/health' || url.pathname === '/metrics';

  /**
   * Only the proxied routes carry the owner token. The shell and its assets hold no credential, and
   * blocking top-level navigation to the dashboard from a link would break a legitimate visit; the
   * anti-framing header is what stops a foreign page embedding it.
   */
  if (proxied && !isSameOrigin(request)) {
    forbidden(response);
    return;
  }

  if (proxied) {
    proxy(request, response);
    return;
  }

  if (url.pathname === '/' || url.pathname === '/index.html') {
    response.writeHead(302, { location: '/dashboard', ...SECURITY_HEADERS });
    response.end();
    return;
  }

  if (url.pathname === '/dashboard' || url.pathname.startsWith('/dashboard/')) {
    shell(response);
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
  const file = resolve(join(root, pathname));
  const rel = relative(root, file);
  if (!rel || rel.startsWith('..') || !existsSync(file) || statSync(file).isDirectory()) {
    response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    response.end('not found');
    return;
  }
  response.writeHead(200, {
    'content-type': types[extname(file).toLowerCase()] ?? 'application/octet-stream',
    'cache-control': extname(file) === '.html' ? 'no-store' : 'public, max-age=31536000, immutable',
    ...SECURITY_HEADERS,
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
