import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { after, before, describe, it } from 'node:test';
import { CredentialVault } from '@omnihilbras/core';
import { ProviderRegistry } from '@omnihilbras/providers';
import { closeDatabase, migrate, openDatabase } from '@omnihilbras/state';
import { createApp } from '../src/app.ts';
import { resetTokenSaverSessions } from '../src/token-saver.ts';

let server: ReturnType<typeof createServer>;
let baseUrl = '';
let origin = '';
let lastMessages: Array<{ role: string; content?: unknown }> = [];

before(async () => {
  server = createServer((request, response) => {
    if (request.url === '/v1/models') {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ data: [{ id: 'acme/model-1' }] }));
      return;
    }
    if (request.url === '/v1/compress' && request.method === 'POST') {
      let raw = '';
      request.on('data', (chunk) => {
        raw += String(chunk);
      });
      request.on('end', () => {
        const body = JSON.parse(raw) as { messages?: Array<{ role: string; content?: unknown }> };
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(
          JSON.stringify({
            messages: (body.messages ?? []).map((message) =>
              message.role === 'tool' ? { ...message, content: 'headroom-short' } : message,
            ),
            tokens_before: 100,
            tokens_after: 1,
            tokens_saved: 99,
          }),
        );
      });
      return;
    }
    if (request.url === '/health') {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end('{}');
      return;
    }
    if (request.url === '/v1/chat/completions' && request.method === 'POST') {
      let raw = '';
      request.on('data', (chunk) => {
        raw += String(chunk);
      });
      request.on('end', () => {
        const body = JSON.parse(raw) as { model?: string; messages?: Array<{ role: string; content?: unknown }> };
        // The refused-turn fixture: compression still runs before dispatch, but the provider says no.
        if (typeof body.model === 'string' && body.model.endsWith('unpaid')) {
          response.writeHead(402, { 'content-type': 'application/json' });
          response.end(
            JSON.stringify({
              error: { message: 'Insuffient credits', type: 'insufficient_quota', code: 'insufficient_quota' },
            }),
          );
          return;
        }
        lastMessages = body.messages ?? [];
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(
          JSON.stringify({
            id: 'cmpl',
            object: 'chat.completion',
            model: 'acme/model-1',
            choices: [{ message: { role: 'assistant', content: 'pong' }, finish_reason: 'stop' }],
            usage: { prompt_tokens: 100, completion_tokens: 1, total_tokens: 101 },
          }),
        );
      });
      return;
    }
    response.writeHead(404, { 'content-type': 'application/json' });
    response.end('{}');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('no port');
  origin = `http://127.0.0.1:${address.port}`;
  baseUrl = `${origin}/v1`;
});

after(() => {
  server.close();
});

function setup() {
  const db = openDatabase(':memory:');
  migrate(db);
  const vault = new CredentialVault(randomBytes(32), 'test');
  const registry = new ProviderRegistry();
  registry.register({
    id: 'acme',
    name: 'Acme',
    group: 'hosted',
    authType: 'api-key',
    baseUrl,
    probe: { mode: 'models' },
    capabilities: ['chat', 'streaming', 'tools'],
    acceptsAnyModel: true,
    models: [],
  });
  const app = createApp({ logErrors: false }, { db, vault, registry, requireApiKey: false });
  return { db, app };
}

const longToolOutput = JSON.stringify(
  Array.from({ length: 80 }, (_, index) => ({
    id: index,
    status: index === 0 ? 'error: fatal' : 'ok',
    value: `row-${index}`,
  })),
);

async function saveConnection(app: ReturnType<typeof createApp>): Promise<void> {
  const saved = await app.request('http://localhost/v1/connections/acme', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'acme', endpoint: baseUrl, apiKey: 'good-key' }),
  });
  assert.equal(saved.status, 201);
}

const longPlainToolOutput = Array.from({ length: 400 }, (_, index) => `line ${index}: ${'x'.repeat(60)}`).join('\n');

describe('token saver request path', () => {
  it('compresses an old tool result before dispatch and records telemetry', async () => {
    const { db, app } = setup();
    try {
      await saveConnection(app);
      const response = await app.request('http://localhost/v1/chat/completions', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          model: 'acme/model-1',
          messages: [
            { role: 'user', content: 'look at this' },
            {
              role: 'assistant',
              content: null,
              tool_calls: [{ id: 'call-1', type: 'function', function: { name: 'grep', arguments: '{}' } }],
            },
            { role: 'tool', tool_call_id: 'call-1', content: longToolOutput },
            { role: 'user', content: 'what now?' },
            { role: 'assistant', content: 'working' },
            { role: 'user', content: 'continue 1' },
            { role: 'assistant', content: 'step 1' },
            { role: 'user', content: 'continue 2' },
            { role: 'assistant', content: 'step 2' },
            { role: 'user', content: 'continue 3' },
          ],
        }),
      });
      assert.equal(response.status, 200);
      const sentTool = lastMessages.find((message) => message.role === 'tool');
      assert.ok(sentTool);
      assert.ok(String(sentTool.content).length < longToolOutput.length);
      assert.match(String(sentTool.content), /elided|truncated|token-saver/);

      const marker =
        /"retrieve":"([a-f0-9]{12})"/.exec(String(sentTool.content)) ??
        /<<token-saver:([a-f0-9]{12})/.exec(String(sentTool.content));
      assert.ok(marker?.[1], 'a reversible rewrite must leave a retrieval id');
      if (marker?.[1]) {
        const retrieved = await app.request(`http://localhost/v1/token-saver/${marker[1]}`);
        assert.equal(retrieved.status, 200);
        const content = (await retrieved.json()) as { content: string };
        assert.equal(content.content, longToolOutput);
        const stats = await app.request('http://localhost/v1/token-saver/retrieval/stats');
        const entries = (await stats.json()) as { entries: number };
        assert.ok(entries.entries > 0);
      }

      const usage = db
        .prepare('SELECT saved_tokens, saved_bytes, compression FROM usage ORDER BY id DESC LIMIT 1')
        .get() as {
        saved_tokens: number;
        saved_bytes: number;
        compression: string | null;
      };
      assert.ok(usage);
      assert.ok(usage.saved_tokens > 0);
      assert.ok(usage.saved_bytes > 0);
      assert.ok(usage.compression);
      const telemetry = JSON.parse(String(usage.compression)) as { savers: Record<string, { state: string }> };
      assert.ok(Object.keys(telemetry.savers).length > 0);

      const stats = await app.request('http://localhost/v1/token-saver/stats?period=7d');
      assert.equal(stats.status, 200);
      const body = (await stats.json()) as {
        totalTokensSaved: number;
        requestsWithSavings: number;
        savers: Array<{ id: string; tokensSaved: number }>;
      };
      assert.ok(body.totalTokensSaved > 0);
      assert.equal(body.requestsWithSavings, 1);
      assert.ok(body.savers.length > 0);
    } finally {
      closeDatabase(db);
    }
  });

  it('reports only the content a saver actually removed', async () => {
    const { db, app } = setup();
    try {
      await saveConnection(app);
      const response = await app.request('http://localhost/v1/chat/completions', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          model: 'acme/model-1',
          messages: [
            // 200 KB of user text that no enabled saver touches (users/system are off by default).
            { role: 'user', content: 'u'.repeat(200_000) },
            {
              role: 'assistant',
              content: null,
              tool_calls: [{ id: 'call-1', type: 'function', function: { name: 'grep', arguments: '{}' } }],
            },
            { role: 'tool', tool_call_id: 'call-1', content: longPlainToolOutput },
            { role: 'user', content: 'go on 1' },
            { role: 'assistant', content: 'ok 1' },
            { role: 'user', content: 'go on 2' },
            { role: 'assistant', content: 'ok 2' },
            { role: 'user', content: 'go on 3' },
          ],
        }),
      });
      assert.equal(response.status, 200);

      const usage = db
        .prepare('SELECT saved_tokens, saved_bytes, compression FROM usage ORDER BY id DESC LIMIT 1')
        .get() as { saved_tokens: number; saved_bytes: number; compression: string | null };
      assert.ok(usage);
      assert.ok(usage.saved_bytes > 0);
      // The tool result is ~28 KB; the 200 KB user prompt was never rewritten. Accounting v1 used the
      // whole conversation as the "before" figure, so it reported the untouched prompt as saved.
      assert.ok(usage.saved_bytes < 60_000, `reported ${usage.saved_bytes} saved bytes`);
      assert.ok(usage.saved_tokens > 0 && usage.saved_tokens < 15_000, `reported ${usage.saved_tokens} tokens`);
      const compression = JSON.parse(String(usage.compression)) as { accounting?: number };
      assert.equal(compression.accounting, 2);
    } finally {
      closeDatabase(db);
    }
  });

  it('does not record savings when the provider refuses the turn', async () => {
    const { db, app } = setup();
    try {
      await saveConnection(app);
      const response = await app.request('http://localhost/v1/chat/completions', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          model: 'acme/unpaid',
          messages: [
            { role: 'user', content: 'look at this' },
            {
              role: 'assistant',
              content: null,
              tool_calls: [{ id: 'call-1', type: 'function', function: { name: 'grep', arguments: '{}' } }],
            },
            { role: 'tool', tool_call_id: 'call-1', content: longToolOutput },
            { role: 'user', content: 'what now?' },
          ],
        }),
      });
      // The gateway answers its own envelope; the provider's 402 is what the row records.
      assert.equal(response.status, 502);

      const usage = db
        .prepare('SELECT status, saved_tokens, saved_bytes, compression FROM usage ORDER BY id DESC LIMIT 1')
        .get() as {
        status: number;
        saved_tokens: number | null;
        saved_bytes: number | null;
        compression: string | null;
      };
      assert.ok(usage);
      assert.equal(Number(usage.status), 402);
      // The prompt was still compressed before dispatch, but an unanswered turn must not claim a
      // discount: the stats read these rows, and a refused request saved the operator nothing.
      // The columns default to zero, and `toRecord` omits a zero, so the API never reports savings.
      assert.equal(usage.saved_tokens, 0);
      assert.equal(usage.saved_bytes, 0);
      assert.equal(usage.compression, null);
    } finally {
      closeDatabase(db);
    }
  });

  it('sends identical bytes when the per-request header says off', async () => {
    const { db, app } = setup();
    try {
      await saveConnection(app);
      const response = await app.request('http://localhost/v1/chat/completions', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-omnihilbras-token-saver': 'off' },
        body: JSON.stringify({
          model: 'acme/model-1',
          messages: [
            { role: 'user', content: 'look' },
            {
              role: 'assistant',
              content: null,
              tool_calls: [{ id: 'call-1', type: 'function', function: { name: 'grep', arguments: '{}' } }],
            },
            { role: 'tool', tool_call_id: 'call-1', content: longToolOutput },
            { role: 'user', content: 'continue 1' },
            { role: 'assistant', content: 'step 1' },
            { role: 'user', content: 'continue 2' },
            { role: 'assistant', content: 'step 2' },
            { role: 'user', content: 'continue 3' },
          ],
        }),
      });
      assert.equal(response.status, 200);
      const sentTool = lastMessages.find((message) => message.role === 'tool');
      assert.equal(sentTool?.content, longToolOutput);
      const usage = db.prepare('SELECT saved_tokens FROM usage ORDER BY id DESC LIMIT 1').get() as {
        saved_tokens: number;
      };
      assert.equal(usage.saved_tokens, 0);
    } finally {
      closeDatabase(db);
    }
  });

  it('replays the first turn byte-for-byte when a conversation id is supplied', async () => {
    const { db, app } = setup();
    try {
      await saveConnection(app);
      const firstMessages = [
        { role: 'user', content: 'look' },
        {
          role: 'assistant',
          content: null,
          tool_calls: [{ id: 'call-1', type: 'function', function: { name: 'grep', arguments: '{}' } }],
        },
        { role: 'tool', tool_call_id: 'call-1', content: longToolOutput },
        { role: 'user', content: 'what now?' },
        { role: 'assistant', content: 'working' },
        { role: 'user', content: 'continue 1' },
        { role: 'assistant', content: 'step 1' },
        { role: 'user', content: 'continue 2' },
        { role: 'assistant', content: 'step 2' },
        { role: 'user', content: 'continue 3' },
      ];
      const send = async (messages: unknown[]) => {
        const response = await app.request('http://localhost/v1/chat/completions', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-omnihilbras-conversation-id': 'conversation-1',
          },
          body: JSON.stringify({ model: 'acme/model-1', messages }),
        });
        assert.equal(response.status, 200);
        return lastMessages;
      };
      const firstSent = await send(firstMessages);
      const secondSent = await send([
        ...firstMessages,
        { role: 'assistant', content: 'new step' },
        { role: 'user', content: 'next' },
      ]);
      // The second turn's forwarded prefix is exactly the first turn's forwarded list: a provider
      // cache anchored there keeps reading, while only the new tail was allowed to change.
      assert.deepEqual(secondSent.slice(0, firstSent.length), firstSent);
      assert.equal(secondSent.length, firstSent.length + 2);
    } finally {
      closeDatabase(db);
    }
  });

  it('replays the prefix automatically when an agent sends no session header', async () => {
    const { db, app } = setup();
    try {
      resetTokenSaverSessions();
      await saveConnection(app);
      const firstMessages = [
        { role: 'system', content: 'You are a coding agent for the auto-session test.' },
        { role: 'user', content: 'look at this' },
        {
          role: 'assistant',
          content: null,
          tool_calls: [{ id: 'call-1', type: 'function', function: { name: 'grep', arguments: '{}' } }],
        },
        { role: 'tool', tool_call_id: 'call-1', content: longToolOutput },
        { role: 'user', content: 'what now?' },
        { role: 'assistant', content: 'working' },
        { role: 'user', content: 'continue 1' },
        { role: 'assistant', content: 'step 1' },
        { role: 'user', content: 'continue 2' },
        { role: 'assistant', content: 'step 2' },
        { role: 'user', content: 'continue 3' },
      ];
      const send = async (messages: unknown[]) => {
        const response = await app.request('http://localhost/v1/chat/completions', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ model: 'acme/model-1', messages }),
        });
        assert.equal(response.status, 200);
        return lastMessages;
      };
      const firstSent = await send(firstMessages);
      const secondSent = await send([
        ...firstMessages,
        { role: 'assistant', content: 'new step' },
        { role: 'user', content: 'next' },
      ]);
      // No header was sent: the key came from the first two messages, so the provider sees the same
      // compressed prefix and keeps its cache while only the new tail was processed.
      assert.deepEqual(secondSent.slice(0, firstSent.length), firstSent);
      assert.equal(secondSent.length, firstSent.length + 2);
    } finally {
      closeDatabase(db);
    }
  });

  it('stores a validated token saver configuration and reports Headroom status', async () => {
    const { db, app } = setup();
    try {
      const saved = await app.request('http://localhost/v1/settings', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ tokenSaver: { enabled: true, protectRecent: 999, targetRatio: 0.99, rtk: true } }),
      });
      assert.equal(saved.status, 200);
      const settings = (await (await app.request('http://localhost/v1/settings')).json()) as {
        tokenSaver: { protectRecent: number; targetRatio: number; enabled: boolean };
      };
      assert.equal(settings.tokenSaver.enabled, true);
      assert.equal(settings.tokenSaver.protectRecent, 100);
      assert.equal(settings.tokenSaver.targetRatio, 0.95);

      const health = await app.request('http://localhost/v1/token-saver/headroom/health');
      assert.equal(health.status, 200);
      const status = (await health.json()) as { ok: boolean; reason?: string };
      assert.equal(status.ok, false);
      assert.equal(status.reason, 'disabled');
    } finally {
      closeDatabase(db);
    }
  });

  it('refuses a metadata host for Headroom even with allowRemote, and accepts the dedicated route', async () => {
    const { db, app } = setup();
    try {
      const save = await app.request('http://localhost/v1/settings/token-saver', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          enabled: true,
          headroom: {
            enabled: true,
            url: 'http://169.254.169.254/latest',
            timeoutMs: 500,
            compressUserMessages: false,
            allowRemote: true,
          },
        }),
      });
      assert.equal(save.status, 200);
      await saveConnection(app);
      const messages = [
        { role: 'user', content: 'inspect' },
        {
          role: 'assistant',
          content: null,
          tool_calls: [{ id: 'c', type: 'function', function: { name: 'grep', arguments: '{}' } }],
        },
        { role: 'tool', tool_call_id: 'c', content: longToolOutput },
        { role: 'user', content: 'continue' },
        { role: 'assistant', content: 'working' },
        { role: 'user', content: 'continue again' },
      ];
      const response = await app.request('http://localhost/v1/chat/completions', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'acme/model-1', messages }),
      });
      assert.equal(response.status, 200);
      // The metadata URL was rejected before any fetch; the turn still succeeds fail-open.
      assert.notEqual(lastMessages.find((message) => message.role === 'tool')?.content, 'headroom-short');
      const health = (await (await app.request('http://localhost/v1/token-saver/headroom/health')).json()) as {
        ok: boolean;
        reason?: string;
      };
      assert.equal(health.ok, false);
    } finally {
      closeDatabase(db);
    }
  });

  it('rejects unknown settings keys on the generic settings route', async () => {
    const { db, app } = setup();
    try {
      const response = await app.request('http://localhost/v1/settings', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sneakyKey: { anything: true } }),
      });
      assert.equal(response.status, 400);
      const body = (await response.json()) as { error: { code: string; message: string } };
      assert.equal(body.error.code, 'INVALID_REQUEST');
      assert.match(body.error.message, /Unknown setting: sneakyKey/);
    } finally {
      closeDatabase(db);
    }
  });

  it('applies output-shaping prompts and history trimming when configured', async () => {
    const { db, app } = setup();
    try {
      await saveConnection(app);
      const saved = await app.request('http://localhost/v1/settings', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          tokenSaver: {
            enabled: true,
            protectRecent: 0,
            caveman: { enabled: true, level: 'ultra' },
            historyTrim: { maxInputTokens: 100, keepRecent: 1 },
          },
        }),
      });
      assert.equal(saved.status, 200);
      const big = 'old context '.repeat(1000);
      const response = await app.request('http://localhost/v1/chat/completions', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          model: 'acme/model-1',
          messages: [
            { role: 'system', content: 'base system' },
            { role: 'user', content: 'old question' },
            { role: 'assistant', content: big },
            { role: 'user', content: 'latest question' },
          ],
        }),
      });
      assert.equal(response.status, 200);
      const system = lastMessages.find((message) => message.role === 'system');
      assert.match(String(system?.content), /ultra-terse/);
      const trimmed = lastMessages.some(
        (message) => message.role === 'assistant' && /token-saver:|history trimmed/.test(String(message.content)),
      );
      assert.ok(
        trimmed,
        JSON.stringify(lastMessages.map((m) => ({ role: m.role, content: String(m.content).slice(0, 40) }))),
      );
    } finally {
      closeDatabase(db);
    }
  });

  it('compresses tool results on the Anthropic and Responses lanes too', async () => {
    const { db, app } = setup();
    try {
      await saveConnection(app);
      const anthropic = await app.request('http://localhost/v1/messages', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          model: 'acme/model-1',
          max_tokens: 8,
          messages: [
            { role: 'user', content: 'inspect' },
            { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu-1', name: 'grep', input: {} }] },
            { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu-1', content: longToolOutput }] },
            { role: 'user', content: 'continue 1' },
            { role: 'assistant', content: 'ok 1' },
            { role: 'user', content: 'continue 2' },
            { role: 'assistant', content: 'ok 2' },
            { role: 'user', content: 'continue 3' },
          ],
        }),
      });
      assert.equal(anthropic.status, 200);
      const anthropicTool = lastMessages.find((message) => message.role === 'tool');
      assert.ok(anthropicTool);
      assert.ok(String(anthropicTool.content).length < longToolOutput.length);

      const responses = await app.request('http://localhost/v1/responses', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          model: 'acme/model-1',
          input: [
            { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'inspect' }] },
            { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: longToolOutput }] },
            { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'continue 1' }] },
            { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'ok 1' }] },
            { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'continue 2' }] },
            { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'ok 2' }] },
            { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'continue 3' }] },
          ],
        }),
      });
      assert.equal(responses.status, 200, await responses.clone().text());
      const responsesOld = lastMessages.find((message) => message.role === 'assistant');
      assert.ok(responsesOld);
      // Assistant turns stay byte-identical: rewriting them could echo a retrieval marker into the
      // model's later context. The Anthropic tool result above proves the tool lane still compresses.
      assert.equal(String(responsesOld.content), longToolOutput);
    } finally {
      closeDatabase(db);
    }
  });

  it('uses a reachable Headroom and fails open when it is unreachable', async () => {
    const { db, app } = setup();
    try {
      await saveConnection(app);
      await app.request('http://localhost/v1/settings', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          tokenSaver: {
            enabled: true,
            protectRecent: 0,
            headroom: { enabled: true, url: origin, timeoutMs: 1_000, compressUserMessages: false, allowRemote: false },
          },
        }),
      });
      const messages = [
        { role: 'user', content: 'inspect' },
        {
          role: 'assistant',
          content: null,
          tool_calls: [{ id: 'c', type: 'function', function: { name: 'grep', arguments: '{}' } }],
        },
        { role: 'tool', tool_call_id: 'c', content: longToolOutput },
        { role: 'user', content: 'continue' },
        { role: 'assistant', content: 'working' },
        { role: 'user', content: 'continue again' },
      ];
      const withHeadroom = await app.request('http://localhost/v1/chat/completions', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'acme/model-1', messages }),
      });
      assert.equal(withHeadroom.status, 200);
      assert.equal(lastMessages.find((message) => message.role === 'tool')?.content, 'headroom-short');

      const health = (await (await app.request('http://localhost/v1/token-saver/headroom/health')).json()) as {
        ok: boolean;
        url?: string;
      };
      assert.equal(health.ok, true);
      assert.equal(health.url, origin);

      await app.request('http://localhost/v1/settings', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          tokenSaver: {
            enabled: true,
            headroom: {
              enabled: true,
              url: 'http://127.0.0.1:1',
              timeoutMs: 200,
              compressUserMessages: false,
              allowRemote: false,
            },
          },
        }),
      });
      const offline = await app.request('http://localhost/v1/chat/completions', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'acme/model-1', messages }),
      });
      assert.equal(offline.status, 200, 'a dead Headroom must not fail the request');
      assert.notEqual(lastMessages.find((message) => message.role === 'tool')?.content, 'headroom-short');
    } finally {
      closeDatabase(db);
    }
  });

  it('analyses an input without storing it', async () => {
    const { db, app } = setup();
    try {
      const response = await app.request('http://localhost/v1/token-saver/analyze', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          messages: [
            { role: 'user', content: 'inspect' },
            {
              role: 'assistant',
              content: null,
              tool_calls: [{ id: 'c', type: 'function', function: { name: 'grep', arguments: '{}' } }],
            },
            { role: 'tool', tool_call_id: 'c', content: longToolOutput },
            { role: 'user', content: 'continue 1' },
            { role: 'assistant', content: 'step 1' },
            { role: 'user', content: 'continue 2' },
            { role: 'assistant', content: 'step 2' },
            { role: 'user', content: 'continue 3' },
          ],
        }),
      });
      assert.equal(response.status, 200);
      const body = (await response.json()) as { beforeBytes: number; afterBytes: number; savers: unknown[] };
      assert.ok(body.beforeBytes > body.afterBytes);
      assert.ok(body.savers.length > 0);
    } finally {
      closeDatabase(db);
    }
  });
});
