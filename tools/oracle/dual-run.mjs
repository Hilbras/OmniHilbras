#!/usr/bin/env node
/**
 * Runs the v4 gateway and the v5 gateway side by side and compares the public
 * contract they share. This is the cutover rehearsal harness: it does not need
 * provider credentials, only the two launchers.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const v4Root = process.env.OMNIHILBRAS_V4_ROOT ?? '/mnt/sda3/work/Hilbras/OmniHilbras.old';
const v4Entry = join(v4Root, 'cli/server/gateway.mjs');
const v5Entry = join(root, 'apps/cli/server/gateway.mjs');
const ports = { v4: 20281, v5: 20282 };
const work = mkdtempSync(join(tmpdir(), 'oh-dual-'));

const children = [];

function startGateway(entry, port, dataDir) {
  if (!existsSync(entry)) throw new Error(`missing gateway entry: ${entry}`);
  mkdirSync(dataDir, { recursive: true });
  const child = spawn(process.execPath, [entry], {
    env: {
      ...process.env,
      OMNIHILBRAS_DATA_DIR: dataDir,
      OMNIHILBRAS_PORT: String(port),
      OMNIHILBRAS_REQUIRE_API_KEY: '0',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', () => {});
  child.stderr.on('data', () => {});
  children.push(child);
  return child;
}

async function waitFor(port, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/health`);
      if (response.ok) return true;
    } catch {
      // not ready
    }
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 200));
  }
  return false;
}

function hostRequest(port, host) {
  return new Promise((resolvePromise) => {
    const req = httpRequest(
      { hostname: '127.0.0.1', port, path: '/health', method: 'GET', headers: { host } },
      (res) => {
        let data = '';
        res.on('data', (chunk) => {
          data += chunk;
        });
        res.on('end', () => {
          let body;
          try {
            body = JSON.parse(data);
          } catch {
            body = data;
          }
          resolvePromise({ status: res.statusCode ?? 0, body });
        });
      },
    );
    req.on('error', () => resolvePromise(0));
    req.end();
  });
}

async function get(port, path, options = {}) {
  const response = await fetch(`http://127.0.0.1:${port}${path}`, options);
  const text = await response.text();
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    body = text;
  }
  return { status: response.status, body, headers: response.headers };
}

const checks = [];
function check(name, pass, detail) {
  checks.push({ name, pass, detail });
}

try {
  startGateway(v4Entry, ports.v4, join(work, 'v4'));
  startGateway(v5Entry, ports.v5, join(work, 'v5'));

  const [v4Ready, v5Ready] = await Promise.all([waitFor(ports.v4), waitFor(ports.v5)]);
  if (!v4Ready || !v5Ready) throw new Error(`gateway did not start (v4=${v4Ready}, v5=${v5Ready})`);

  for (const [label, port] of [
    ['v4', ports.v4],
    ['v5', ports.v5],
  ]) {
    const health = await get(port, '/health');
    check(
      `${label} /health shape`,
      health.status === 200 &&
        health.body?.service === 'omnihilbras-gateway' &&
        typeof health.body?.build?.version === 'string',
      `status=${health.status} service=${health.body?.service}`,
    );
    const index = await get(port, '/');
    check(
      `${label} / index`,
      index.status === 200 && index.body?.service === 'omnihilbras-gateway',
      `status=${index.status}`,
    );
    const missing = await get(port, '/definitely-missing');
    check(
      `${label} 404 envelope`,
      missing.status === 404 && missing.body?.error?.code === 'NOT_FOUND',
      `status=${missing.status} code=${missing.body?.error?.code}`,
    );
    const models = await get(port, '/v1/models');
    check(
      `${label} /v1/models list`,
      models.status === 200 && models.body?.object === 'list' && Array.isArray(models.body?.data),
      `status=${models.status} object=${models.body?.object}`,
    );
    const host = await hostRequest(port, 'evil.example');
    check(
      `${label} rejects a foreign Host`,
      host.status === 421 && host.body?.error?.code === 'MISDIRECTED_REQUEST',
      `status=${host.status} code=${host.body?.error?.code}`,
    );
  }

  const v4Preflight = await get(ports.v4, '/v1/keys', {
    method: 'OPTIONS',
    headers: { origin: 'http://localhost:20137', 'access-control-request-method': 'GET' },
  });
  const v5Preflight = await get(ports.v5, '/v1/keys', {
    method: 'OPTIONS',
    headers: { origin: 'http://localhost:20137', 'access-control-request-method': 'GET' },
  });
  check(
    'CORS preflight parity',
    v4Preflight.status === v5Preflight.status &&
      v4Preflight.headers.get('access-control-allow-origin') === v5Preflight.headers.get('access-control-allow-origin'),
    `v4=${v4Preflight.status}/${v4Preflight.headers.get('access-control-allow-origin')} v5=${v5Preflight.status}/${v5Preflight.headers.get('access-control-allow-origin')}`,
  );

  for (const result of checks) {
    console.log(`${result.pass ? 'PASS' : 'FAIL'}  ${result.name}  (${result.detail})`);
  }
  const failures = checks.filter((result) => !result.pass);
  console.log(`\n${checks.length - failures.length}/${checks.length} checks matched.`);
  process.exitCode = failures.length === 0 ? 0 : 1;
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
} finally {
  for (const child of children) child.kill('SIGTERM');
  await new Promise((resolvePromise) => setTimeout(resolvePromise, 500));
  rmSync(work, { recursive: true, force: true });
}
