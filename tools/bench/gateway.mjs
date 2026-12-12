#!/usr/bin/env node
/**
 * Local benchmark: mock upstream + bundled gateway, measured with autocannon.
 * Numbers are a smoke measurement of gateway overhead, not a provider benchmark.
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import autocannon from 'autocannon';
import { startMockProvider } from './mock-provider.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const gatewayEntry = join(root, 'apps/cli/server/gateway.mjs');
const ports = { gateway: 20291, provider: 20292 };
const work = mkdtempSync(join(tmpdir(), 'oh-bench-'));
let provider;
let gateway;

async function waitFor(port) {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/health`);
      if (response.ok) return;
    } catch {
      // retry
    }
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 150));
  }
  throw new Error(`gateway did not start on ${port}`);
}

function report(name, result) {
  const ms = (value) => `${value.toFixed(2)}ms`;
  console.log(
    `${name}: ${Math.round(result.requests.average)} req/s · p50 ${ms(result.latency.p50)} · p95 ${ms(result.latency.p97_5)} · p99 ${ms(result.latency.p99)}`,
  );
}

try {
  provider = await startMockProvider(ports.provider);
  gateway = spawn(process.execPath, [gatewayEntry], {
    env: {
      ...process.env,
      OMNIHILBRAS_DATA_DIR: join(work, 'data'),
      OMNIHILBRAS_PORT: String(ports.gateway),
      OMNIHILBRAS_REQUIRE_API_KEY: '0',
      OMNIHILBRAS_PROVIDER_URL: `http://127.0.0.1:${ports.provider}/v1`,
      OMNIHILBRAS_PROVIDER_KEY: 'bench',
      OMNIHILBRAS_MODEL: 'demo',
    },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  await waitFor(ports.gateway);

  report(
    'GET /health',
    await autocannon({ url: `http://127.0.0.1:${ports.gateway}/health`, connections: 20, duration: 5 }),
  );
  report(
    'POST /v1/chat/completions',
    await autocannon({
      url: `http://127.0.0.1:${ports.gateway}/v1/chat/completions`,
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'demo', messages: [{ role: 'user', content: 'hi' }] }),
      connections: 20,
      duration: 5,
    }),
  );
} finally {
  gateway?.kill('SIGTERM');
  provider?.close();
  await new Promise((resolvePromise) => setTimeout(resolvePromise, 300));
  rmSync(work, { recursive: true, force: true });
}
