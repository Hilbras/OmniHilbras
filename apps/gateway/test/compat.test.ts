import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CredentialVault, createApiKey, createConnection, recordUsage } from '@omnihilbras/core';
import { createProviderRegistry } from '@omnihilbras/providers';
import { closeDatabase, migrate, openDatabase } from '@omnihilbras/state';
import { createApp } from '../src/app.ts';
import { resetReleaseCheck } from '../src/release-check.ts';
import { ensureDefaultVirtualModel } from '../src/virtual-models.ts';

/**
 * The v4 dashboard's contract, answered by the v5 gateway.
 *
 * The frontend is a source port, so these are the exact envelopes its pages read: usage with
 * totals/breakdown/cost, keys with limits and measured use, routing with resilience, prompts grouped
 * by name, virtual models, and backup export/verify. A change here is a change to the dashboard.
 */
function setup() {
  const db = openDatabase(':memory:');
  migrate(db);
  const key = createApiKey(db, { name: 'owner', role: 'owner' });
  const vault = new CredentialVault(Buffer.alloc(32, 3), 'k1');
  const app = createApp(
    { logErrors: false },
    { db, vault, registry: createProviderRegistry(), requireApiKey: false, dataDir: '/tmp/test-workspace' },
  );
  return { db, app, key, vault };
}

describe('v4 dashboard compatibility', () => {
  it('serves usage with totals, breakdown, cost and retention', async () => {
    const { db, app } = setup();
    try {
      recordUsage(db, {
        requestId: 'v4-1',
        at: new Date().toISOString(),
        providerId: 'openai',
        model: 'gpt-4o',
        connectionId: 'conn-1',
        apiKeyId: 'key-1',
        endpoint: '/v1/chat/completions',
        status: 200,
        promptTokens: 10,
        completionTokens: 20,
        totalTokens: 30,
        costMicroUsd: 2500,
        latencyMs: 120,
      });
      recordUsage(db, {
        requestId: 'v4-2',
        at: new Date().toISOString(),
        providerId: 'openai',
        model: 'gpt-4o',
        endpoint: '/v1/chat/completions',
        status: 500,
        promptTokens: 1,
        completionTokens: 0,
        totalTokens: 1,
        latencyMs: 80,
      });
      const response = await app.request('http://localhost/v1/usage?period=7d&limit=10');
      assert.equal(response.status, 200);
      const body = (await response.json()) as {
        recording: boolean;
        totals: { requests: number; succeeded: number; failed: number; inputTokens: number };
        records: Array<{ id: string; outcome: string; inputTokens: number }>;
        breakdown: { byProvider: Array<{ id: string; requests: number }>; byModel: unknown[] };
        cost: { costUsd: number; pricedRequests: number };
        retained: { backend: string; records: number };
      };
      assert.equal(body.recording, true);
      assert.equal(body.totals.requests, 2);
      assert.equal(body.totals.succeeded, 1);
      assert.equal(body.totals.failed, 1);
      assert.equal(body.totals.inputTokens, 11);
      const first = body.records.find((row) => row.id === 'v4-1');
      assert.equal(first?.outcome, 'success');
      assert.equal(first?.inputTokens, 10);
      const failure = body.records.find((row) => row.id === 'v4-2');
      assert.equal(failure?.outcome, 'failure');
      assert.equal(body.breakdown.byProvider[0]?.id, 'openai');
      assert.equal(body.breakdown.byModel.length, 1);
      assert.equal(body.cost.costUsd, 0.0025);
      assert.equal(body.cost.pricedRequests, 1);
      assert.equal(body.retained.backend, 'sqlite');
      assert.equal(body.retained.records, 2);
    } finally {
      closeDatabase(db);
    }
  });

  it('serves the v4 keys envelope and applies limits', async () => {
    const { db, app } = setup();
    try {
      const listed = await app.request('http://localhost/v1/keys');
      const list = (await listed.json()) as {
        keys: Array<{ id: string; enabled: boolean; requests: number }>;
        requireApiKey: boolean;
      };
      assert.equal(list.requireApiKey, false);
      assert.equal(list.keys.length, 1);
      assert.equal(list.keys[0]?.enabled, true);

      const id = list.keys[0]?.id;
      const patched = await app.request(`http://localhost/v1/keys/${id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'renamed', rpm: 30, budget: { usd: 5, period: 'month' } }),
      });
      assert.equal(patched.status, 200);
      const body = (await patched.json()) as { apiKey: { name: string; rpm: number; budget: { usd: number } } };
      assert.equal(body.apiKey.name, 'renamed');
      assert.equal(body.apiKey.rpm, 30);
      assert.equal(body.apiKey.budget.usd, 5);

      const disabled = await app.request(`http://localhost/v1/keys/${id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ enabled: false }),
      });
      assert.equal(((await disabled.json()) as { apiKey: { enabled: boolean } }).apiKey.enabled, false);
    } finally {
      closeDatabase(db);
    }
  });

  it('exposes and updates an API key role', async () => {
    const { db, app } = setup();
    try {
      const listed = await app.request('http://localhost/v1/keys');
      const list = (await listed.json()) as { keys: Array<{ id: string; role: string }> };
      const id = list.keys[0]?.id;
      assert.ok(id);
      assert.equal(list.keys[0]?.role, 'owner');

      const patched = await app.request(`http://localhost/v1/keys/${id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ role: 'operator' }),
      });
      assert.equal(patched.status, 200);
      assert.equal(((await patched.json()) as { apiKey: { role: string } }).apiKey.role, 'operator');

      const invalid = await app.request(`http://localhost/v1/keys/${id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ role: 'superuser' }),
      });
      assert.equal(invalid.status, 400);
      const row = db.prepare('SELECT role FROM api_keys WHERE id = ?').get(id) as { role: string };
      assert.equal(row.role, 'operator');
    } finally {
      closeDatabase(db);
    }
  });

  it('projects connections and routing into the v4 shapes', async () => {
    const { db, app } = setup();
    try {
      createConnection(
        db,
        { providerId: 'openai', authType: 'api-key', label: 'primary', priority: 2 },
        { probe: { verifiedAt: new Date().toISOString(), models: ['gpt-4o'], latencyMs: 40 }, credential: 'sealed' },
      );
      const connections = await app.request('http://localhost/v1/connections');
      const list = (await connections.json()) as {
        data: Array<{ name: string; hasCredential: boolean; modelIds: string[]; resilience: { timeoutMs: number } }>;
      };
      assert.equal(list.data[0]?.name, 'primary');
      assert.equal(list.data[0]?.hasCredential, true);
      assert.deepEqual(list.data[0]?.modelIds, ['gpt-4o']);
      assert.equal(list.data[0]?.resilience.timeoutMs, 60_000);

      const routing = await app.request('http://localhost/v1/routing');
      const state = (await routing.json()) as {
        failureThreshold: number;
        connections: Array<{ connectionId: string; providerId: string; resilience: { timeoutMs: number } }>;
      };
      assert.equal(state.failureThreshold, 3);
      assert.equal(state.connections[0]?.providerId, 'openai');
      assert.equal(state.connections[0]?.resilience.timeoutMs, 60_000);
      // `/v1/health/:providerId` now performs a real probe; it is covered against a local mock in
      // provider-actions.test.ts, so this shape test does not reach the public internet.
    } finally {
      closeDatabase(db);
    }
  });

  it('persists virtual models', async () => {
    const { db, app } = setup();
    try {
      const created = await app.request('http://localhost/v1/virtual-models', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          id: 'oh/test',
          name: 'Test',
          targets: [{ connectionId: 'conn-1', upstreamModelId: 'gpt-4o' }],
        }),
      });
      assert.equal(created.status, 201);
      const listed = await app.request('http://localhost/v1/virtual-models');
      const list = (await listed.json()) as { data: Array<{ id: string; strategy: string }> };
      assert.equal(list.data[0]?.id, 'oh/test');
      assert.equal(list.data[0]?.strategy, 'priority');

      const updated = await app.request(`http://localhost/v1/virtual-models/${encodeURIComponent('oh/test')}`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ strategy: 'fastest', targets: [] }),
      });
      assert.equal(((await updated.json()) as { model: { strategy: string } }).model.strategy, 'fastest');

      const removed = await app.request(`http://localhost/v1/virtual-models/${encodeURIComponent('oh/test')}`, {
        method: 'DELETE',
      });
      assert.equal(((await removed.json()) as { deleted: boolean }).deleted, true);
    } finally {
      closeDatabase(db);
    }
  });

  it('normalizes a router virtual model and preserves its roles on rename', async () => {
    const { db, app } = setup();
    try {
      const target = { connectionId: 'conn-1', upstreamModelId: 'gpt-4o', priority: 0, enabled: true };
      const created = await app.request('http://localhost/v1/virtual-models', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          id: 'oh/auto',
          name: 'Auto',
          strategy: 'router',
          enabled: true,
          brain: { targets: [target], maxTokens: 9000 },
          roles: [
            { id: 'Coder', label: 'Coder', description: 'Code.', targets: [target] },
            { id: 'bad id', label: 'Broken', description: '', targets: [target] },
            { id: 'coder', label: 'Duplicate', description: '', targets: [target] },
          ],
          defaultRole: 'Coder',
          digestMaxChars: 500,
        }),
      });
      assert.equal(created.status, 201);
      const body = (await created.json()) as {
        model: {
          brain: { maxTokens: number };
          roles: Array<{ id: string; label: string }>;
          defaultRole: string;
          digestMaxChars: number;
        };
      };
      assert.equal(body.model.brain.maxTokens, 1024);
      assert.deepEqual(
        body.model.roles.map((role) => role.id),
        ['coder'],
      );
      assert.equal(body.model.roles[0]?.label, 'Coder');
      assert.equal(body.model.defaultRole, 'coder');
      assert.equal(body.model.digestMaxChars, 1000);

      const renamed = await app.request('http://localhost/v1/virtual-models/oh%2Fauto', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'Renamed' }),
      });
      const updated = (await renamed.json()) as { model: { name: string; roles: unknown[] } };
      assert.equal(updated.model.name, 'Renamed');
      assert.equal(updated.model.roles.length, 1);
    } finally {
      closeDatabase(db);
    }
  });

  it('normalizes a phase virtual model and preserves its pair on rename', async () => {
    const { db, app } = setup();
    try {
      const target = { connectionId: 'conn-1', upstreamModelId: 'gpt-4o', priority: 0, enabled: true };
      const created = await app.request('http://localhost/v1/virtual-models', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          id: 'oh/planexec',
          name: 'Plan / execute',
          strategy: 'phase',
          enabled: true,
          phases: { plan: [target], execute: [{ ...target, upstreamModelId: 'gpt-4o-mini' }] },
          defaultPhase: 'PLAN',
        }),
      });
      assert.equal(created.status, 201);
      const body = (await created.json()) as {
        model: {
          phases: { plan: unknown[]; execute: Array<{ upstreamModelId: string }> };
          defaultPhase: string;
        };
      };
      assert.equal(body.model.phases.plan.length, 1);
      assert.equal(body.model.phases.execute[0]?.upstreamModelId, 'gpt-4o-mini');
      assert.equal(body.model.defaultPhase, 'plan');

      const renamed = await app.request('http://localhost/v1/virtual-models/oh%2Fplanexec', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'Renamed' }),
      });
      const updated = (await renamed.json()) as {
        model: { name: string; phases: { plan: unknown[]; execute: unknown[] } };
      };
      assert.equal(updated.model.name, 'Renamed');
      assert.equal(updated.model.phases.plan.length, 1);
      assert.equal(updated.model.phases.execute.length, 1);
    } finally {
      closeDatabase(db);
    }
  });

  it('seeds oh/auto disabled and idempotently', async () => {
    const { db, app } = setup();
    try {
      assert.equal(ensureDefaultVirtualModel(db), true);
      assert.equal(ensureDefaultVirtualModel(db), false);
      const listed = await app.request('http://localhost/v1/virtual-models');
      const list = (await listed.json()) as {
        data: Array<{ id: string; enabled: boolean; strategy: string }>;
      };
      const auto = list.data.find((model) => model.id === 'oh/auto');
      const planExec = list.data.find((model) => model.id === 'oh/plan-exec');
      assert.equal(auto?.enabled, false);
      assert.equal(auto?.strategy, 'router');
      assert.equal(planExec?.enabled, false);
      assert.equal(planExec?.strategy, 'phase');
    } finally {
      closeDatabase(db);
    }
  });

  it('groups prompts by name and renders placeholders', async () => {
    const { db, app } = setup();
    try {
      const created = await app.request('http://localhost/v1/prompts', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'greeting', content: 'Hello {{name}}' }),
      });
      const prompt = (await created.json()) as { prompt: { id: string; versions: Array<{ version: number }> } };
      assert.equal(prompt.prompt.versions[0]?.version, 1);

      const listed = await app.request('http://localhost/v1/prompts');
      const list = (await listed.json()) as {
        available: boolean;
        prompts: Array<{ name: string; variables: string[]; versions: Array<{ variables: string[] }> }>;
      };
      assert.equal(list.available, true);
      assert.deepEqual(list.prompts[0]?.versions[0]?.variables, ['name']);

      const rendered = await app.request(`http://localhost/v1/prompts/${prompt.prompt.id}/render`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ values: { name: 'world' } }),
      });
      assert.equal(((await rendered.json()) as { content: string }).content, 'Hello world');
    } finally {
      closeDatabase(db);
    }
  });

  it('upserts MCP servers and validates their transport config on test', async () => {
    const { db, app } = setup();
    try {
      const saved = await app.request('http://localhost/v1/mcp/servers/fs', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'fs', transport: 'stdio', command: 'npx', args: ['-y', 'fs'] }),
      });
      assert.equal(saved.status, 200);
      const listed = await app.request('http://localhost/v1/mcp/servers');
      const list = (await listed.json()) as {
        enabled: boolean;
        data: Array<{ id: string; command: string; args: string[] }>;
      };
      assert.equal(list.enabled, true);
      assert.equal(list.data[0]?.command, 'npx');
      assert.deepEqual(list.data[0]?.args, ['-y', 'fs']);

      // A bare `npx` is not spawnable without a shell, so the runtime refuses it by name.
      const tested = await app.request('http://localhost/v1/mcp/servers/fs/test', { method: 'POST' });
      const result = (await tested.json()) as { ok: boolean; error: string };
      assert.equal(result.ok, false);
      assert.match(result.error, /absolute command path/);

      // The failure is persisted so the page shows "unreachable" after a reload, not "not tested".
      const after = await app.request('http://localhost/v1/mcp/servers');
      const rows = (await after.json()) as { data: Array<{ connected: boolean; lastError?: string }> };
      assert.equal(rows.data[0]?.connected, false);
      assert.match(rows.data[0]?.lastError ?? '', /absolute command path/);
    } finally {
      closeDatabase(db);
    }
  });

  it('exports and verifies an encrypted backup', async () => {
    const { db, app, vault } = setup();
    try {
      // A real sealed credential plus one envelope that no longer opens: export must count both and
      // still finish, instead of failing the whole backup on a single unreadable credential.
      createConnection(
        db,
        { providerId: 'openai', authType: 'api-key', label: 'backup' },
        { credential: vault.seal('conn-backup', { type: 'api-key', apiKey: 'sk-backup' }) },
        'conn-backup',
      );
      createConnection(
        db,
        { providerId: 'openai', authType: 'api-key', label: 'broken' },
        { credential: 'not-a-sealed-envelope' },
        'conn-broken',
      );
      const exported = await app.request('http://localhost/v1/backup/export', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ passphrase: 'correct horse battery staple' }),
      });
      assert.equal(exported.status, 200);
      const body = (await exported.json()) as {
        backup: Record<string, unknown>;
        sections: { connections: number; credentials: number; credentialsUnreadable: number };
      };
      assert.equal(body.backup.format, 'omnihilbras-backup');
      assert.equal(body.backup.algorithm, 'aes-256-gcm');
      assert.equal(body.sections.connections, 2);
      assert.equal(body.sections.credentials, 1);
      assert.equal(body.sections.credentialsUnreadable, 1);

      const verified = await app.request('http://localhost/v1/backup/verify', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ passphrase: 'correct horse battery staple', backup: body.backup }),
      });
      const preview = (await verified.json()) as {
        valid: boolean;
        source?: { dataDir?: string | null };
        sections: { apiKeys: number; connections: number; credentials: number };
      };
      assert.equal(preview.valid, true);
      assert.equal(preview.source?.dataDir, '/tmp/test-workspace');
      assert.equal(preview.sections.apiKeys, 1);
      assert.equal(preview.sections.connections, 2);
      assert.equal(preview.sections.credentials, 1);

      const wrong = await app.request('http://localhost/v1/backup/verify', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ passphrase: 'wrong passphrase', backup: body.backup }),
      });
      assert.equal(wrong.status, 400);
    } finally {
      closeDatabase(db);
    }
  });

  it('serves the v4 settings view and operator stores', async () => {
    const { db, app } = setup();
    try {
      const settings = await app.request('http://localhost/v1/settings');
      const body = (await settings.json()) as {
        settings: { host: string; port: number; corsOrigins: string[]; endpoints: { openai: string } };
      };
      assert.equal(body.settings.host, '127.0.0.1');
      assert.ok(Array.isArray(body.settings.corsOrigins));
      assert.match(body.settings.endpoints.openai, /\/v1$/);

      const info = await app.request('http://localhost/v1/system/info');
      const system = (await info.json()) as { version: string; dataDir: string | null };
      assert.equal(system.dataDir, '/tmp/test-workspace');
      assert.match(system.version, /^\d+\.\d+\.\d+/);

      for (const path of ['/v1/mitm', '/v1/proxy-pools', '/v1/tunnels']) {
        const response = await app.request(`http://localhost${path}`);
        const store = (await response.json()) as { data: unknown[]; object: string };
        assert.deepEqual(store.data, []);
        assert.equal(store.object, 'list');
      }

      // Skills are a real store now: the page reads what POST wrote.
      const emptySkills = await app.request('http://localhost/v1/skills');
      const builtinSkills = ((await emptySkills.json()) as { data: Array<{ id: string; builtin?: boolean }> }).data;
      assert.ok(builtinSkills.length >= 4);
      assert.ok(builtinSkills.every((skill) => skill.builtin === true));
      const created = await app.request('http://localhost/v1/skills', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: 'demo-skill', name: 'Demo', content: 'Do the thing.' }),
      });
      assert.equal(created.status, 201);
      const listed = (await (await app.request('http://localhost/v1/skills')).json()) as {
        data: Array<{ id: string; enabled: boolean }>;
      };
      assert.equal(listed.data.length, builtinSkills.length + 1);
      assert.equal(listed.data.find((skill) => skill.id === 'demo-skill')?.id, 'demo-skill');
      assert.equal(listed.data[0]?.enabled, true);
      const removed = await app.request('http://localhost/v1/skills/demo-skill', { method: 'DELETE' });
      assert.equal(removed.status, 200);

      // The release check talks to npm; stub it so the compatibility suite stays offline and
      // deterministic. The value is what the dashboard would compare against its build version.
      const originalFetch = globalThis.fetch;
      globalThis.fetch = (async () =>
        new Response(JSON.stringify({ version: '9.9.9' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })) as typeof fetch;
      resetReleaseCheck();
      try {
        const update = await app.request('http://localhost/v1/system/update');
        assert.equal(((await update.json()) as { version?: string }).version, '9.9.9');
      } finally {
        globalThis.fetch = originalFetch;
        resetReleaseCheck();
      }
    } finally {
      closeDatabase(db);
    }
  });
});
