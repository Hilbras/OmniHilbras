import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import {
  pidAlive,
  portAvailable,
  readPidFile,
  reclaimDesktopPort,
  removePidFile,
  writePidFile,
} from '../src/port-reclaim.mjs';

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

function fakeGateway(port, service) {
  const source = `
    const http = require('node:http');
    const server = http.createServer((_request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ service: process.env.SERVICE }));
    });
    server.listen(Number(process.env.PORT), '127.0.0.1', () => console.log('ready'));
  `;
  const child = spawn(process.execPath, ['-e', source], {
    env: { ...process.env, PORT: String(port), SERVICE: service },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('fake gateway did not start')), 5_000);
    child.once('error', reject);
    child.stdout.once('data', (chunk) => {
      if (!String(chunk).includes('ready')) return;
      clearTimeout(timer);
      resolve(child);
    });
  });
}

async function stopChild(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise((resolve) => child.once('exit', resolve));
  child.kill('SIGKILL');
  await exited;
}

describe('desktop port reclaim', () => {
  it('reports a free port and clears a stale pid file', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'omnihilbras-port-'));
    const file = join(dir, 'gateway.pid');
    try {
      const nested = join(dir, 'missing', 'deeper', 'gateway.pid');
      assert.equal(writePidFile(nested, 123), true);
      assert.equal(readPidFile(nested), 123);
      const port = await freePort();
      writePidFile(file, 999_999);
      const result = await reclaimDesktopPort({ port, pidFile: file });
      assert.equal(result.status, 'free');
      assert.equal(existsSync(file), false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('leaves a foreign service alone', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'omnihilbras-port-'));
    const file = join(dir, 'gateway.pid');
    const port = await freePort();
    const child = await fakeGateway(port, 'not-omnihilbras');
    try {
      writePidFile(file, child.pid);
      const result = await reclaimDesktopPort({ port, pidFile: file });
      assert.equal(result.status, 'foreign');
      assert.equal(pidAlive(child.pid), true);
      assert.equal(await portAvailable(port), false);
    } finally {
      await stopChild(child);
      removePidFile(file);
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('stops a stale OmniHilbras gateway and frees the port', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'omnihilbras-port-'));
    const file = join(dir, 'gateway.pid');
    const port = await freePort();
    const child = await fakeGateway(port, 'omnihilbras-gateway');
    try {
      writePidFile(file, child.pid);
      const exited = new Promise((resolve) => child.once('exit', resolve));
      const [result] = await Promise.all([reclaimDesktopPort({ port, pidFile: file, log: () => undefined }), exited]);
      assert.equal(result.status, 'reclaimed');
      assert.equal(result.pid, child.pid);
      assert.equal(await portAvailable(port), true);
      assert.equal(readPidFile(file), undefined);
    } finally {
      await stopChild(child);
      removePidFile(file);
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
