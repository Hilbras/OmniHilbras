import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { CredentialVault, createApiKey, createConnection, recordUsage } from '@omnihilbras/core';
import { createProviderRegistry } from '@omnihilbras/providers';
import { closeDatabase, migrate, openDatabase } from '@omnihilbras/state';
import { createApp } from '../src/app.ts';
import { collectBackupPayload } from '../src/backup/payload.ts';
import { BackupScheduler } from '../src/backup/scheduler.ts';
import { BACKUP_SECTIONS } from '../src/backup/sections.ts';

/**
 * Selective export, dry-run diff, integrity checks and scheduled local backups.
 *
 * The passphrase-based tests share one export where a passphrase is needed: scrypt at the current
 * N=2^17 costs ~2 s per derivation, so each extra seal/open is real time in the suite.
 */
function setup(label: string) {
  const db = openDatabase(':memory:');
  migrate(db);
  const vault = new CredentialVault(Buffer.alloc(32, label === 'source' ? 1 : 2), `key-${label}`);
  const app = createApp(
    { logErrors: false },
    { db, vault, registry: createProviderRegistry(), requireApiKey: false, dataDir: `/tmp/${label}-workspace` },
  );
  return { db, vault, app };
}

async function post(app: ReturnType<typeof createApp>, path: string, body: unknown): Promise<Response> {
  return app.request(`http://localhost${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

async function put(app: ReturnType<typeof createApp>, path: string, body: unknown): Promise<Response> {
  return app.request(`http://localhost${path}`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

const passphrase = 'correct horse battery staple';

function seed(source: ReturnType<typeof setup>): void {
  createConnection(
    source.db,
    { providerId: 'openai', authType: 'api-key', label: 'shared', account: 'shared@example.com' },
    {
      endpoint: 'https://api.example.com/v1',
      credential: source.vault.seal('conn-shared', { type: 'api-key', apiKey: 'sk-shared' }),
    },
    'conn-shared',
  );
  createApiKey(source.db, { name: 'shared-key', role: 'operator' });
  source.db
    .prepare('INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)')
    .run('shared.setting', JSON.stringify({ from: 'source' }), new Date().toISOString());
  source.db
    .prepare('INSERT INTO prompts (id, name, body, version, active, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run('prompt-shared', 'shared prompt', 'Hello', 1, 1, new Date().toISOString());
  recordUsage(source.db, {
    requestId: 'usage-selective-1',
    at: new Date().toISOString(),
    providerId: 'openai',
    model: 'gpt-4o',
    endpoint: '/v1/chat/completions',
    status: 200,
    promptTokens: 1,
    completionTokens: 2,
    totalTokens: 3,
  });
}

describe('advanced backup', () => {
  it('exports only the chosen sections and imports only what the file carries', async () => {
    const source = setup('source');
    const destination = setup('destination');
    try {
      seed(source);
      const exported = await post(source.app, '/v1/backup/export', {
        passphrase,
        sections: ['connections', 'settings'],
      });
      assert.equal(exported.status, 200);
      const body = (await exported.json()) as {
        backup: Record<string, unknown>;
        sections: Record<string, number>;
        includedSections: string[];
        manifest: { includedSections: string[]; totalRecords: number };
        integrity: { checksum: string; formatVersion: number; verified: boolean };
      };
      assert.deepEqual(body.includedSections, ['connections', 'settings']);
      assert.deepEqual(body.manifest.includedSections, ['connections', 'settings']);
      assert.equal(body.sections.connections, 1);
      assert.equal(body.sections.settings, 1);
      assert.equal(body.sections.apiKeys, 0);
      assert.equal(body.sections.usage, 0);
      assert.equal(body.integrity.checksum, 'ok');
      assert.equal(body.integrity.verified, true);
      assert.equal(body.backup.checksum?.constructor, Object);
      assert.equal((body.backup.checksum as { algorithm: string }).algorithm, 'sha256');

      // The preview lists the sections the file actually carries, and the warnings name the rest.
      const verified = await post(source.app, '/v1/backup/verify', { passphrase, backup: body.backup });
      assert.equal(verified.status, 200);
      const preview = (await verified.json()) as {
        includedSections: string[];
        sections: Record<string, number>;
        warnings: Array<{ code: string }>;
        integrity: { checksum: string };
      };
      assert.deepEqual(preview.includedSections, ['connections', 'settings']);
      assert.equal(preview.sections.usage, 0);
      assert.equal(preview.integrity.checksum, 'ok');

      // Importing adds the connections and setting, and never creates the unselected rows.
      const imported = await post(destination.app, '/v1/backup/import', { passphrase, backup: body.backup });
      assert.equal(imported.status, 200);
      const result = (await imported.json()) as {
        connections: number;
        apiKeys: number;
        sections: Record<string, number>;
      };
      assert.equal(result.connections, 1);
      assert.equal(result.apiKeys, 0);
      assert.equal(result.sections.usage ?? 0, 0);
      assert.equal((destination.db.prepare('SELECT COUNT(*) AS n FROM prompts').get() as { n: number }).n, 0);
      assert.equal((destination.db.prepare('SELECT COUNT(*) AS n FROM usage').get() as { n: number }).n, 0);
      assert.equal((destination.db.prepare('SELECT COUNT(*) AS n FROM api_keys').get() as { n: number }).n, 0);
    } finally {
      closeDatabase(source.db);
      closeDatabase(destination.db);
    }
  });

  it('refuses an unknown section name instead of silently dropping it', async () => {
    const source = setup('source');
    try {
      const response = await post(source.app, '/v1/backup/export', {
        passphrase,
        sections: ['connections', 'not-a-section'],
      });
      assert.equal(response.status, 400);
      const body = (await response.json()) as { error: { message: string } };
      assert.match(body.error.message, /Unknown backup section "not-a-section"/);
    } finally {
      closeDatabase(source.db);
    }
  });

  it('reports a dry-run diff of an import without keeping any write', async () => {
    const source = setup('source');
    const destination = setup('destination');
    try {
      seed(source);
      const exported = await post(source.app, '/v1/backup/export', { passphrase });
      const { backup } = (await exported.json()) as { backup: Record<string, unknown> };

      // Destination already has the same setting under its own value: it must count as skipped.
      destination.db
        .prepare('INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)')
        .run('shared.setting', JSON.stringify({ from: 'destination' }), new Date().toISOString());

      const preview = await post(destination.app, '/v1/backup/preview', { passphrase, backup });
      assert.equal(preview.status, 200);
      const view = (await preview.json()) as {
        diff: {
          totals: { added: number; skipped: number; updated: number };
          sections: Record<
            string,
            { added: number; skipped: number; items: Array<{ outcome: string; identity: string }> }
          >;
          isNoop: boolean;
        };
      };
      assert.equal(view.diff.isNoop, false);
      assert.equal(view.diff.totals.added > 0, true);
      assert.equal(view.diff.totals.skipped >= 1, true);
      assert.equal(view.diff.sections.settings?.skipped, 1);
      assert.equal(view.diff.sections.settings?.added, 0);
      assert.equal(view.diff.sections.connections?.added, 1);
      assert.ok(view.diff.sections.connections?.items.some((item) => item.outcome === 'added'));

      // Nothing was kept: the destination still has only its own setting and no connections/keys.
      assert.equal(listCount(destination.db, 'connections'), 0);
      assert.equal(listCount(destination.db, 'api_keys'), 0);
      assert.equal(listCount(destination.db, 'prompts'), 0);
      assert.equal(listCount(destination.db, 'usage'), 0);
      assert.equal(listCount(destination.db, 'settings'), 1);
    } finally {
      closeDatabase(source.db);
      closeDatabase(destination.db);
    }
  });

  it('detects a damaged ciphertext before asking for a passphrase to derive a key', async () => {
    const source = setup('source');
    try {
      seed(source);
      const exported = await post(source.app, '/v1/backup/export', { passphrase });
      const { backup } = (await exported.json()) as { backup: Record<string, unknown> };
      const data = String(backup.data);
      const tampered = { ...backup, data: `${data.slice(0, -4)}AAAA` };
      const response = await post(source.app, '/v1/backup/verify', { passphrase, backup: tampered });
      assert.equal(response.status, 400);
      const body = (await response.json()) as { error: { message: string } };
      assert.match(body.error.message, /damaged: its checksum does not match/);
    } finally {
      closeDatabase(source.db);
    }
  });

  it('keeps the scheduled passphrase out of exported settings', () => {
    const source = setup('source');
    try {
      saveScheduleRow(source.db, source.vault, { passphrase: 'scheduled-passphrase', folder: '/tmp/x' });
      const { payload } = collectBackupPayload(
        { db: source.db, vault: source.vault, version: '5.9.0', dataDir: '/tmp/source-workspace' },
        [...BACKUP_SECTIONS],
      );
      const settings = payload.settings as Array<{ key: string }>;
      assert.equal(
        settings.some((setting) => setting.key === 'v5.backupSchedule'),
        false,
      );
    } finally {
      closeDatabase(source.db);
    }
  });

  it('stores, runs and prunes scheduled local backups', async () => {
    const source = setup('source');
    const folder = mkdtempSync(join(tmpdir(), 'oh-backup-schedule-'));
    try {
      seed(source);
      const saved = await put(source.app, '/v1/backup/schedule', {
        enabled: true,
        intervalHours: 2,
        retention: 2,
        folder,
        passphrase,
      });
      assert.equal(saved.status, 200, await saved.clone().text());
      const { schedule } = (await saved.json()) as {
        schedule: {
          configured: boolean;
          enabled: boolean;
          intervalHours: number;
          retention: number;
          folder: string;
          nextRunAt: string | null;
        };
      };
      assert.equal(schedule.configured, true);
      assert.equal(schedule.enabled, true);
      assert.equal(schedule.intervalHours, 2);
      assert.equal(schedule.retention, 2);
      assert.equal(schedule.folder, folder);
      assert.ok(schedule.nextRunAt);

      // The stored setting never contains the passphrase.
      const row = source.db.prepare('SELECT value FROM settings WHERE key = ?').get('v5.backupSchedule') as {
        value: string;
      };
      assert.equal(row.value.includes(passphrase), false);

      const got = await source.app.request('http://localhost/v1/backup/schedule');
      assert.equal(got.status, 200);
      assert.deepEqual(((await got.json()) as { schedule: { enabled: boolean } }).schedule.enabled, true);

      // A manual run writes the file, and it opens with the same passphrase.
      const ran = await post(source.app, '/v1/backup/schedule/run', {});
      assert.equal(ran.status, 200, await ran.clone().text());
      const run = (await ran.json()) as {
        result: { path: string; fileName: string; bytes: number; kept: number; removed: number };
        schedule: { lastStatus: string; lastFile: string; lastBytes: number };
      };
      assert.equal(run.schedule.lastStatus, 'ok');
      assert.equal(run.schedule.lastFile, run.result.fileName);
      assert.equal(run.result.bytes > 0, true);
      assert.equal(existsSync(run.result.path), true);

      const written = JSON.parse(readFileSync(run.result.path, 'utf8')) as Record<string, unknown>;
      const verified = await post(source.app, '/v1/backup/verify', { passphrase, backup: written });
      assert.equal(verified.status, 200);
      const view = (await verified.json()) as { sections: { connections: number }; integrity: { checksum: string } };
      assert.equal(view.sections.connections, 1);
      assert.equal(view.integrity.checksum, 'ok');

      // Retention: run twice more; only two scheduled files survive.
      await new Promise((resolve) => setTimeout(resolve, 20));
      assert.equal((await post(source.app, '/v1/backup/schedule/run', {})).status, 200);
      await new Promise((resolve) => setTimeout(resolve, 20));
      const third = await post(source.app, '/v1/backup/schedule/run', {});
      assert.equal(third.status, 200);
      const thirdBody = (await third.json()) as { result: { kept: number; removed: number } };
      assert.equal(thirdBody.result.kept, 2);
      assert.equal(thirdBody.result.removed >= 1, true);
    } finally {
      closeDatabase(source.db);
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it('validates schedule changes and forgets the passphrase when asked', async () => {
    const source = setup('source');
    try {
      const missingFolder = await put(source.app, '/v1/backup/schedule', { enabled: true });
      assert.equal(missingFolder.status, 400);
      assert.match(
        ((await missingFolder.json()) as { error: { message: string } }).error.message,
        /passphrase|folder/i,
      );
      const relative = await put(source.app, '/v1/backup/schedule', {
        enabled: true,
        folder: 'relative/backups',
        passphrase,
      });
      assert.equal(relative.status, 400);
      assert.match(((await relative.json()) as { error: { message: string } }).error.message, /absolute path/);
      const short = await put(source.app, '/v1/backup/schedule', {
        enabled: false,
        folder: '/tmp/oh-backup-relative-check',
        passphrase: 'short',
      });
      assert.equal(short.status, 400);
      const saved = await put(source.app, '/v1/backup/schedule', {
        enabled: true,
        folder: '/tmp/oh-backup-forget-check',
        passphrase,
      });
      assert.equal(saved.status, 200);
      const forgotten = await put(source.app, '/v1/backup/schedule', { forgetPassphrase: true });
      assert.equal(forgotten.status, 200);
      const schedule = ((await forgotten.json()) as { schedule: { configured: boolean; enabled: boolean } }).schedule;
      assert.equal(schedule.configured, false);
      assert.equal(schedule.enabled, false);
    } finally {
      closeDatabase(source.db);
    }
  });

  it('runs a due scheduled backup from the scheduler tick', async () => {
    const source = setup('source');
    const folder = mkdtempSync(join(tmpdir(), 'oh-backup-tick-'));
    try {
      seed(source);
      const saved = await put(source.app, '/v1/backup/schedule', {
        enabled: true,
        intervalHours: 1,
        retention: 3,
        folder,
        passphrase,
      });
      assert.equal(saved.status, 200);
      // Force the schedule due, as if the interval had elapsed.
      const row = source.db.prepare('SELECT value FROM settings WHERE key = ?').get('v5.backupSchedule') as {
        value: string;
      };
      const stored = JSON.parse(row.value) as Record<string, unknown>;
      stored.nextRunAt = new Date(Date.now() - 60_000).toISOString();
      source.db.prepare('UPDATE settings SET value = ? WHERE key = ?').run(JSON.stringify(stored), 'v5.backupSchedule');

      const runs: Array<{ ok: boolean }> = [];
      const scheduler = new BackupScheduler({
        db: source.db,
        vault: source.vault,
        version: '5.9.0',
        dataDir: '/tmp/source-workspace',
        onRun: (outcome) => runs.push(outcome),
      });
      await scheduler.tick();
      assert.equal(runs.length, 1);
      assert.equal(runs[0]?.ok, true);
      const schedule = (await (await source.app.request('http://localhost/v1/backup/schedule')).json()) as {
        schedule: { lastStatus: string; nextRunAt: string };
      };
      assert.equal(schedule.schedule.lastStatus, 'ok');
      assert.ok(Date.parse(schedule.schedule.nextRunAt) > Date.now());

      // Not due any more: a second tick does nothing.
      await scheduler.tick();
      assert.equal(runs.length, 1);
    } finally {
      closeDatabase(source.db);
      rmSync(folder, { recursive: true, force: true });
    }
  });
});

function listCount(db: ReturnType<typeof openDatabase>, table: string): number {
  return (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
}

function saveScheduleRow(
  db: ReturnType<typeof openDatabase>,
  vault: CredentialVault,
  input: { passphrase: string; folder: string },
): void {
  db.prepare('INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES (?, ?, ?)').run(
    'v5.backupSchedule',
    JSON.stringify({
      enabled: false,
      intervalHours: 24,
      folder: input.folder,
      retention: 7,
      passphraseSealed: vault.seal('v5.backupSchedule', input.passphrase),
    }),
    new Date().toISOString(),
  );
}
