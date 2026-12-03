import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { createGatewayServer, GatewayService, InMemoryApiKeyStore, InMemoryConnectionStore } from '../Kernel/API/dist/src/index.js';
import { ProviderRegistry, InMemorySecretStore } from '../Kernel/API/dist/src/core/index.js';
import { createDashboardToken, publishDashboardToken, dashboardTokenHeader } from '../Kernel/API/dist/src/core/dashboard-token.js';
import { createDashboardServer, dashboardTokenPath } from '../cli/server-src/static.mjs';

/**
 * The shipped CLI dashboard, served by `cli/server-src/static.mjs`, in front of a gateway with key
 * enforcement **on**.
 *
 * ## What this guards (3.74.1)
 *
 * `@hilbras/omnihilbras` ships the gateway and the dashboard in one package and starts both. The per-launch
 * dashboard token is, by design, never handed to the browser — only the server-side proxy adds it
 * (`Kernel/API/src/core/dashboard-token.ts`). So if the shipped static server let the browser call the gateway
 * directly, a fresh install that minted a key would lock itself out of its own dashboard: every management
 * call 401s, the badge says *"Gateway needs sign-in"*, and "reload" cannot help. That was the bug.
 *
 * The fix is to make the shipped server behave like the dev proxy: forward `/v1` and `/health` to the gateway
 * and present the token, but **only** for a request the browser marks same-origin. These tests drive the real
 * proxy against a real gateway to pin four properties, none of which any existing test covered.
 */

// One dashboard origin the gateway allowlists, matching the launcher's default (`--port 20137`).
const DASHBOARD_ORIGIN = 'http://localhost:20137';
const DASHBOARD_HOST_HEADER = 'localhost:20137';

/** The gateway's own writer publishes the token; this proves the shipped reader points at the same file. */
function listenOnEphemeral(server, host = '127.0.0.1') {
  return new Promise((resolve) => server.listen(0, host, () => resolve(server.address().port)));
}

/**
 * A raw request so `host` and `sec-fetch-site` can be set exactly as a browser would — these two headers are
 * what the proxy's trust decision keys on, so `fetch`'s forbidden-header rules cannot drive them.
 */
function raw(port, { method = 'GET', path: urlPath = '/', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const request = http.request({ host: '127.0.0.1', port, method, path: urlPath, headers }, (response) => {
      const chunks = [];
      response.on('data', (chunk) => chunks.push(chunk));
      response.on('end', () => resolve({ status: response.statusCode, text: Buffer.concat(chunks).toString('utf8'), headers: response.headers }));
    });
    request.on('error', reject);
    if (body !== undefined) request.write(body);
    request.end();
  });
}

/** Builds { gateway, static } with enforcement on and the gateway's token published to a throwaway dir. */
async function startPair(t) {
  const env = { XDG_CONFIG_HOME: fs.mkdtempSync(path.join(os.tmpdir(), 'omni-proxy-')) };
  t.after(() => fs.rmSync(env.XDG_CONFIG_HOME, { recursive: true, force: true }));

  // The gateway is the writer of its own token; the shipped server is the reader. They must agree.
  const dashboardToken = createDashboardToken();

  const apiKeys = new InMemoryApiKeyStore();
  await apiKeys.setEnforced(true); // the documented local-mode default for a store that has minted a key.
  const service = new GatewayService(new ProviderRegistry(), new InMemorySecretStore({ ollama: { type: 'api-key', value: 'x' } }), new InMemoryConnectionStore(), apiKeys);
  const gateway = createGatewayServer(service, { corsOrigins: [DASHBOARD_ORIGIN], dashboardToken });
  const gatewayPort = await listenOnEphemeral(gateway);
  await publishDashboardToken(dashboardToken, env, gatewayPort);
  assert.equal(dashboardTokenPath(env, gatewayPort), path.join(env.XDG_CONFIG_HOME, 'omnihilbras', `dashboard-token-${gatewayPort}`), 'the shipped reader points where the gateway writes');
  t.after(() => new Promise((resolve) => gateway.close(resolve)));

  // A throwaway dashboard root with one SPA shell, so the proxy test never depends on a real `dist/`.
  const dashboardRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-dash-'));
  fs.writeFileSync(path.join(dashboardRoot, 'dashboard.html'), '<html><head></head><body>app</body></html>');
  t.after(() => fs.rmSync(dashboardRoot, { recursive: true, force: true }));

  const staticServer = createDashboardServer({ env, dashboardRoot, gatewayHost: '127.0.0.1', gatewayPort }).server;
  const staticPort = await listenOnEphemeral(staticServer);
  t.after(() => new Promise((resolve) => staticServer.close(resolve)));

  return { env, gatewayPort, staticPort, dashboardRoot, dashboardToken, gatewayServer: gateway, staticServer };
}

/**
 * One request through an explicit keep-alive agent, so the response says whether it reused a pooled socket.
 *
 * `raw()` above uses the default agent and cannot answer that question. This helper drives the one property
 * the next test is about: a socket that survived the idle gap is in the agent's free pool, and the next
 * request reuses it (`response.reusedSocket === true`) instead of opening another.
 */
function pooled(port, path, agent, hostHeader) {
  return new Promise((resolve, reject) => {
    const request = http.request({ host: '127.0.0.1', port, path, agent, headers: { host: hostHeader } }, (response) => {
      response.resume();
      // `reusedSocket` is a ClientRequest property: it says whether this request went out on a socket the agent
      // already held, which is the question this test asks.
      response.on('end', () => resolve({ status: response.statusCode, reused: request.reusedSocket === true }));
    });
    request.on('error', reject);
    request.end();
  });
}

test('an idle pooled socket survives the gap between an agent’s turns', async (t) => {
  // Measured on this machine: `Cannot connect to API: write EPIPE` three times in one day of agent turns
  // through the shipped proxy, each `errno -32` / `syscall: write`. Node's default idle keep-alive is 5 s and
  // the clients here pool sockets, so the server could close one exactly as the next request was written into
  // it. Both servers now outlive every client's idle timeout; this drives the gap that used to be fatal.
  const { gatewayPort, staticPort, gatewayServer, staticServer } = await startPair(t);
  for (const [name, server] of [['the gateway', gatewayServer], ['the dashboard proxy', staticServer]]) {
    assert.ok(server.keepAliveTimeout >= 60_000, `${name} still closes idle sockets at Node's 5 s default`);
    assert.ok(server.headersTimeout > server.keepAliveTimeout, `${name} would be killed by its own headers timeout`);
  }

  const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
  t.after(() => agent.destroy());
  const firstProxy = await pooled(staticPort, '/health', agent, DASHBOARD_HOST_HEADER);
  const firstGateway = await pooled(gatewayPort, '/health', agent, `127.0.0.1:${gatewayPort}`);
  assert.equal(firstProxy.status, 200);
  assert.equal(firstGateway.status, 200);

  // **Seven seconds, not five.** Node's default closes the socket at ~5 s, but a client agent only learns about
  // it a fraction later: measured on Node 26, a 5.5 s gap still reused the socket and a 6 s gap did not. Seven
  // seconds therefore fails on the default and passes only on a window that outlives the client, which is what
  // this test is for.
  await new Promise((resolve) => setTimeout(resolve, 7_000));

  const secondProxy = await pooled(staticPort, '/health', agent, DASHBOARD_HOST_HEADER);
  const secondGateway = await pooled(gatewayPort, '/health', agent, `127.0.0.1:${gatewayPort}`);
  assert.equal(secondProxy.status, 200, 'the proxy did not answer after the idle gap');
  assert.equal(secondGateway.status, 200, 'the gateway did not answer after the idle gap');
  assert.equal(secondProxy.reused, true, 'the proxy closed the idle socket before the client did');
  assert.equal(secondGateway.reused, true, 'the gateway closed the idle socket before the client did');
});

test('a fresh install opens its own dashboard with key enforcement on', async (t) => {
  const { staticPort } = await startPair(t);
  // The dashboard page calls its own origin; the shipped server reads the token from disk and presents it.
  const viaProxy = await raw(staticPort, {
    path: '/v1/connections',
    headers: { host: DASHBOARD_HOST_HEADER, 'sec-fetch-site': 'same-origin', accept: 'application/json' },
  });
  assert.equal(viaProxy.status, 200, `a same-origin management call through the shipped proxy must succeed with enforcement on, got ${viaProxy.status}`);
});

test('a dashboard call in the token-publish window waits instead of returning 401', async (t) => {
  // The gateway writes its token only after a successful bind, deliberately, so a process that lost the port
  // race cannot clobber the winner's token. That leaves a few milliseconds where the gateway answers but the
  // file is absent; a dashboard loaded exactly then got a 401 that "reload" fixed. The proxy now waits out
  // that window. This reproduces it: remove the token, answer the request before it is re-published.
  const { env, gatewayPort, staticPort, dashboardToken } = await startPair(t);
  const tokenPath = path.join(env.XDG_CONFIG_HOME, 'omnihilbras', `dashboard-token-${gatewayPort}`);
  fs.rmSync(tokenPath, { force: true });
  const republish = new Promise((resolve) => setTimeout(() => {
    fs.writeFileSync(tokenPath, dashboardToken, { mode: 0o600 });
    resolve();
  }, 75));
  const proxied = await raw(staticPort, { path: '/v1/connections', headers: { host: DASHBOARD_HOST_HEADER, 'sec-fetch-site': 'same-origin' } });
  await republish;
  assert.equal(proxied.status, 200, 'a call made while the token was being published was refused');
});

test('the proxied token is the dashboard token the gateway itself published', async (t) => {
  const { env, gatewayPort, staticPort } = await startPair(t);
  // Positive through the proxy (token attached server-side): trusted, 200.
  const proxied = await raw(staticPort, { path: '/v1/connections', headers: { host: DASHBOARD_HOST_HEADER, 'sec-fetch-site': 'same-origin' } });
  assert.equal(proxied.status, 200, 'the shipped proxy presents the published token and the dashboard is trusted');

  // Negative straight to the gateway: the SAME allowlisted origin but NO token → the token is what grants trust.
  const noToken = await raw(gatewayPort, { path: '/v1/connections', headers: { host: `127.0.0.1:${gatewayPort}`, origin: DASHBOARD_ORIGIN, 'sec-fetch-site': 'same-origin' } });
  assert.equal(noToken.status, 401, 'an allowlisted Origin without the token is still refused — the gate was not loosened');

  // And with the token the gateway accepts, presented directly, it is trusted again — proving which value grants it.
  const token = fs.readFileSync(path.join(env.XDG_CONFIG_HOME, 'omnihilbras', `dashboard-token-${gatewayPort}`), 'utf8').trim();
  const withToken = await raw(gatewayPort, { path: '/v1/connections', headers: { host: `127.0.0.1:${gatewayPort}`, origin: DASHBOARD_ORIGIN, 'sec-fetch-site': 'same-origin', [dashboardTokenHeader]: token } });
  assert.equal(withToken.status, 200, 'the gateway accepts exactly the token it published');
});

test('the static server does not follow a symlink out of the dashboard root', async (t) => {
  // Measured before the fix: `logo.png -> /tmp/outside/secret.txt` under the root served the outside file.
  const { staticPort, dashboardRoot } = await startPair(t);
  const fsMod = await import('node:fs');
  const osMod = await import('node:os');
  const pathMod = await import('node:path');
  const outside = fsMod.mkdtempSync(pathMod.join(osMod.tmpdir(), 'omni-outside-'));
  t.after(() => fsMod.rmSync(outside, { recursive: true, force: true }));
  const secret = pathMod.join(outside, 'secret.txt');
  fsMod.writeFileSync(secret, 'OUTSIDE-THE-DASHBOARD-ROOT');
  fsMod.symlinkSync(secret, pathMod.join(dashboardRoot, 'logo.png'));

  const throughLink = await raw(staticPort, { path: '/logo.png', headers: { host: DASHBOARD_HOST_HEADER } });
  assert.equal(throughLink.status, 404, 'a symlink under the root served a file outside it');
  assert.doesNotMatch(throughLink.text, /OUTSIDE-THE-DASHBOARD-ROOT/);
});

test('a cross-site page reaching the dashboard origin does not get the token', async (t) => {
  const { staticPort } = await startPair(t);
  // Exactly what a malicious webpage does: fetch http://localhost:20137/v1/connections from another site.
  // The browser marks it cross-site, so the shipped proxy must NOT present the token, and the gateway refuses.
  const crossSite = await raw(staticPort, { path: '/v1/connections', headers: { host: DASHBOARD_HOST_HEADER, origin: 'https://evil.example', 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'cors' } });
  assert.notEqual(crossSite.status, 200, `a cross-site request must not be served as the dashboard, got ${crossSite.status}`);
});

test('the served shell points the browser at its own origin', async (t) => {
  const { staticPort, dashboardRoot } = await startPair(t);
  // Without this, the production build would call the gateway directly and the proxy could never attach the token.
  const shell = await raw(staticPort, { path: '/dashboard', headers: { host: DASHBOARD_HOST_HEADER } });
  assert.equal(shell.status, 200, 'the SPA shell is served');
  assert.match(shell.text, /globalThis\.__OMNIHILBRAS_GATEWAY_URL__=window\.location\.origin;/, 'the shell sets the gateway address to the page origin so calls are same-origin and reach the proxy');
  // A framed dashboard is a clickjacking target whose clicks carry the admin token, so the shell refuses framing.
  assert.equal(shell.headers['x-frame-options'], 'DENY', 'the shell can be framed by another origin');
  assert.match(String(shell.headers['content-security-policy']), /frame-ancestors 'none'/, 'the modern framing policy is missing');
});
