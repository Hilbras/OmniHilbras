import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { parseArgs, start, status, stop } from '../src/commands.mjs';
import { tokenFile } from '../src/paths.mjs';
import { isAlive, tailFile } from '../src/process.mjs';

describe('cli helpers', () => {
  it('parses flags and positional args', () => {
    const args = parseArgs(['--port', '20260', '--json']);
    assert.equal(args.port, '20260');
    assert.equal(args.json, true);
    assert.deepEqual(parseArgs(['status', 'extra'])._, ['status', 'extra']);
  });

  it('detects live and dead pids', () => {
    assert.equal(isAlive(process.pid), true);
    assert.equal(isAlive(99999999), false);
  });

  it('tails a file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'oh-cli-tail-'));
    try {
      const path = join(dir, 'log');
      writeFileSync(path, 'a\nb\nc\n');
      assert.equal(tailFile(path, 2), 'b\nc');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('cli lifecycle', () => {
  const dir = mkdtempSync(join(tmpdir(), 'oh-cli-e2e-'));
  const port = 20261;

  before(() => {
    process.env.OMNIHILBRAS_DATA_DIR = dir;
    process.env.OMNIHILBRAS_PORT = String(port);
  });

  after(async () => {
    await stop();
    delete process.env.OMNIHILBRAS_DATA_DIR;
    delete process.env.OMNIHILBRAS_PORT;
    rmSync(dir, { recursive: true, force: true });
  });

  it('starts, reports status, creates a 0600 token and stops', { timeout: 20000 }, async () => {
    assert.equal(await start({ port: String(port) }), 0);
    assert.equal(await status({}), 0);
    assert.equal(statSync(tokenFile(dir)).mode & 0o777, 0o600);
    assert.equal(await stop(), 0);
    assert.equal(await status({}), 1);
  });
});
