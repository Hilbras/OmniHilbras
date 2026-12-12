import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { closeDatabase, migrate, openDatabase } from '@omnihilbras/state';
import {
  createBatch,
  createWebhook,
  deleteCache,
  deleteWebhook,
  getBatch,
  getCache,
  listBatches,
  listCache,
  listWebhooks,
  putCache,
  setWebhookEnabled,
  updateBatchStatus,
} from '../src/index.ts';

function database() {
  const db = openDatabase(':memory:');
  migrate(db);
  return db;
}

describe('webhooks', () => {
  it('creates, lists, toggles and deletes without exposing the secret', () => {
    const db = database();
    try {
      const webhook = createWebhook(
        db,
        { url: 'https://example.com/hook', events: ['request.completed'] },
        'hook_1',
        'sealed-secret',
      );
      assert.equal('secret' in webhook, false);
      assert.equal(listWebhooks(db).length, 1);
      assert.equal(setWebhookEnabled(db, 'hook_1', false), true);
      const row = db.prepare('SELECT secret FROM webhooks WHERE id = ?').get('hook_1');
      assert.ok(row);
      assert.equal(row.secret, 'sealed-secret');
      assert.equal(deleteWebhook(db, 'hook_1'), true);
      assert.equal(listWebhooks(db).length, 0);
    } finally {
      closeDatabase(db);
    }
  });
});

describe('batches', () => {
  it('creates, reads, updates and lists', () => {
    const db = database();
    try {
      const batch = createBatch(db, { endpoint: '/v1/chat/completions', input: { model: 'x' } }, 'batch_1');
      assert.equal(batch.status, 'queued');
      assert.equal(getBatch(db, 'batch_1')?.endpoint, '/v1/chat/completions');
      assert.equal(updateBatchStatus(db, 'batch_1', 'completed', { ok: true }), true);
      const updated = getBatch(db, 'batch_1');
      assert.equal(updated?.status, 'completed');
      assert.deepEqual(updated?.output, { ok: true });
      assert.equal(listBatches(db).length, 1);
    } finally {
      closeDatabase(db);
    }
  });
});

describe('cache', () => {
  it('stores, reads, expires and deletes entries', () => {
    const db = database();
    try {
      putCache(db, 'k1', 'v1', 60);
      assert.equal(getCache(db, 'k1'), 'v1');
      assert.equal(listCache(db).length, 1);
      db.prepare('UPDATE cache_entries SET expires_at = ? WHERE key = ?').run('2000-01-01T00:00:00.000Z', 'k1');
      assert.equal(getCache(db, 'k1'), null);
      assert.equal(listCache(db).length, 0);
      putCache(db, 'k2', 'v2');
      assert.equal(deleteCache(db, 'k2'), true);
      assert.equal(getCache(db, 'k2'), null);
    } finally {
      closeDatabase(db);
    }
  });
});
