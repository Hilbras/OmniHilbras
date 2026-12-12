import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { closeDatabase, migrate, openDatabase } from '@omnihilbras/state';
import {
  activatePrompt,
  createGuardrail,
  createMcpServer,
  createPrompt,
  deleteGuardrail,
  deleteMcpServer,
  deletePrompt,
  listGuardrails,
  listMcpServers,
  listPrompts,
  setGuardrailEnabled,
  setMcpServerEnabled,
} from '../src/index.ts';

function database() {
  const db = openDatabase(':memory:');
  migrate(db);
  return db;
}

describe('prompts', () => {
  it('versions by name and moves activation', () => {
    const db = database();
    try {
      const v1 = createPrompt(db, { name: 'system', body: 'one' });
      assert.equal(v1.version, 1);
      assert.equal(v1.active, false);
      const v2 = createPrompt(db, { name: 'system', body: 'two', activate: true });
      assert.equal(v2.version, 2);
      const rows = listPrompts(db);
      assert.equal(rows.length, 2);
      assert.equal(rows.find((row) => row.id === v1.id)?.active, false);
      assert.equal(rows.find((row) => row.id === v2.id)?.active, true);
      assert.equal(activatePrompt(db, v1.id), true);
      assert.equal(listPrompts(db).find((row) => row.id === v1.id)?.active, true);
      assert.equal(deletePrompt(db, v1.id), true);
      assert.equal(listPrompts(db).length, 1);
    } finally {
      closeDatabase(db);
    }
  });
});

describe('mcp servers', () => {
  it('creates, lists, toggles and deletes', () => {
    const db = database();
    try {
      const server = createMcpServer(db, {
        name: 'filesystem',
        transport: 'stdio',
        config: { command: 'npx', args: ['-y', '@modelcontextprotocol/server-filesystem'] },
      });
      assert.equal(server.enabled, true);
      assert.equal(listMcpServers(db).length, 1);
      assert.equal(setMcpServerEnabled(db, server.id, false), true);
      assert.equal(listMcpServers(db)[0]?.enabled, false);
      assert.equal(deleteMcpServer(db, server.id), true);
      assert.equal(listMcpServers(db).length, 0);
    } finally {
      closeDatabase(db);
    }
  });
});

describe('guardrails', () => {
  it('creates, lists, toggles and deletes', () => {
    const db = database();
    try {
      const guardrail = createGuardrail(db, {
        name: 'redact-emails',
        policy: { redact: ['email'] },
      });
      assert.equal(guardrail.enabled, true);
      assert.equal(listGuardrails(db).length, 1);
      assert.equal(setGuardrailEnabled(db, guardrail.id, false), true);
      assert.equal(listGuardrails(db)[0]?.enabled, false);
      assert.equal(deleteGuardrail(db, guardrail.id), true);
      assert.equal(listGuardrails(db).length, 0);
    } finally {
      closeDatabase(db);
    }
  });
});
