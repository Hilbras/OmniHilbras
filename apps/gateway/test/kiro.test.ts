import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { after, before, describe, it } from 'node:test';
import { CredentialVault, createConnection, setConnectionProbe } from '@omnihilbras/core';
import { createProviderRegistry, encodeEventFrame } from '@omnihilbras/providers';
import { closeDatabase, migrate, openDatabase } from '@omnihilbras/state';
import { createApp } from '../src/app.ts';

/**
 * Kiro through the gateway: a sealed OAuth credential, a live catalog, and a real EventStream turn.
 * The AWS hosts are replaced by a local server through the operator overrides; every other layer is
 * the production path.
 */
let server: ReturnType<typeof createServer>;
let base = '';
let upstreamStatus = 200;
let toolMode = false;
const seen: Array<{ url: string; headers: Record<string, unknown>; body: string }> = [];

before(async () => {
  server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      seen.push({ url: request.url ?? '', headers: request.headers, body });
      if (request.url === '/oauth/device/authorization') {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(
          JSON.stringify({
            deviceCode: 'social-device-code',
            userCode: 'ABCD-EFGH',
            verificationUriComplete: `${base}/login?user_code=ABCD-EFGH`,
            intervalInMilliseconds: 1000,
            expiresInMilliseconds: 600000,
          }),
        );
        return;
      }
      if (request.url === '/oauth/device/poll') {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(
          JSON.stringify({
            accessToken: 'social-access',
            refreshToken: 'social-refresh',
            expiresIn: 3600,
            profileArn: 'arn:aws:codewhisperer:us-east-1:1:profile/SOCIAL',
          }),
        );
        return;
      }
      if (request.url === '/oauth/token') {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(
          JSON.stringify({
            accessToken: 'social-access',
            refreshToken: 'social-refresh',
            expiresIn: 3600,
            profileArn: 'arn:aws:codewhisperer:us-east-1:1:profile/SOCIAL',
          }),
        );
        return;
      }
      if (request.url?.startsWith('/ListAvailableModels')) {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(
          JSON.stringify({
            models: [
              { modelId: 'claude-sonnet-4.5', modelName: 'Sonnet 4.5', tokenLimits: { maxInputTokens: 200000 } },
              { modelId: 'glm-5', modelName: 'GLM 5' },
            ],
          }),
        );
        return;
      }
      if (upstreamStatus !== 200) {
        response.writeHead(upstreamStatus, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ message: 'Improperly formed request.', reason: 'REQUEST_BODY_INVALID' }));
        return;
      }
      const frames = toolMode
        ? [
            encodeEventFrame({ ':event-type': 'assistantResponseEvent' }, { content: 'Checking. ' }),
            encodeEventFrame(
              { ':event-type': 'toolUseEvent' },
              { name: 'lookup', toolUseId: 'call_1', input: '{"q":"x"}' },
            ),
            encodeEventFrame({ ':event-type': 'messageStopEvent' }, { stopReason: 'tool_use' }),
          ]
        : [
            encodeEventFrame({ ':event-type': 'assistantResponseEvent' }, { content: 'pong' }),
            encodeEventFrame({ ':event-type': 'messageStopEvent' }, { stopReason: 'end_turn' }),
          ];
      response.writeHead(200, { 'content-type': 'application/vnd.amazon.eventstream' });
      for (const frame of frames) response.write(Buffer.from(frame));
      response.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('no port');
  base = `http://127.0.0.1:${address.port}`;
  process.env.OMNIHILBRAS_KIRO_ENDPOINTS = `${base}/generateAssistantResponse`;
  process.env.OMNIHILBRAS_KIRO_CATALOG_URL = `${base}/ListAvailableModels`;
  process.env.OMNIHILBRAS_KIRO_SOCIAL_BASE = base;
  process.env.OMNIHILBRAS_KIRO_IDE_VERSION = '1.7.2';
});

after(() => {
  delete process.env.OMNIHILBRAS_KIRO_ENDPOINTS;
  delete process.env.OMNIHILBRAS_KIRO_CATALOG_URL;
  delete process.env.OMNIHILBRAS_KIRO_SOCIAL_BASE;
  delete process.env.OMNIHILBRAS_KIRO_IDE_VERSION;
  server.close();
});

function setup() {
  const db = openDatabase(':memory:');
  migrate(db);
  const vault = new CredentialVault(randomBytes(32), 'test');
  const registry = createProviderRegistry();
  const manifest = registry.get('kiro');
  assert.ok(manifest);
  const id = 'conn_kiro';
  const credential = {
    type: 'oauth',
    accessToken: 'access-token',
    refreshToken: 'refresh-token',
    profileArn: 'arn:aws:codewhisperer:us-east-1:1:profile/TEST',
    authMethod: 'builder-id',
    region: 'us-east-1',
  };
  const connection = createConnection(
    db,
    { providerId: 'kiro', authType: 'oauth', label: 'Kiro' },
    {
      endpoint: manifest.baseUrl,
      credential: vault.seal(id, credential),
      credentialType: 'oauth',
      credentialExpiresAt: new Date(Date.now() + 3600_000).toISOString(),
    },
    id,
  );
  setConnectionProbe(db, connection.id, {
    verifiedAt: new Date().toISOString(),
    models: ['claude-sonnet-4.5'],
    latencyMs: 1,
  });
  const app = createApp({ logErrors: false }, { db, vault, registry, requireApiKey: false });
  return { app, db, connection };
}

describe('Kiro gateway surface', () => {
  it('serves a non-streaming turn and sends the credential shape upstream', async () => {
    upstreamStatus = 200;
    seen.length = 0;
    const { app, db } = setup();
    try {
      const response = await app.request('http://localhost/v1/chat/completions', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          model: 'kiro/claude-sonnet-4.5',
          messages: [{ role: 'user', content: 'ping' }],
        }),
      });
      assert.equal(response.status, 200);
      const body = (await response.json()) as {
        object?: string;
        choices?: Array<{ message?: { content?: string }; finish_reason?: string }>;
      };
      assert.equal(body.object, 'chat.completion');
      assert.equal(body.choices?.[0]?.message?.content, 'pong');
      assert.equal(body.choices?.[0]?.finish_reason, 'stop');

      const sent = seen.find((entry) => entry.url?.includes('generateAssistantResponse'));
      assert.ok(sent);
      assert.equal(sent.headers['x-amzn-codewhisperer-profile-arn'], 'arn:aws:codewhisperer:us-east-1:1:profile/TEST');
      assert.equal(sent.headers['x-amzn-kiro-agent-mode'], 'spec');
      assert.equal(sent.headers['x-amz-target'], undefined);
      const payload = JSON.parse(sent.body) as {
        conversationState?: { chatTriggerType?: string; currentMessage?: { userInputMessage?: { origin?: string } } };
        profileArn?: string;
        systemPrompt?: unknown;
        inferenceConfig?: { maxTokens?: number };
      };
      assert.equal(payload.conversationState?.chatTriggerType, 'MANUAL');
      assert.equal(payload.conversationState?.currentMessage?.userInputMessage?.origin, 'AI_EDITOR');
      assert.equal(payload.profileArn, 'arn:aws:codewhisperer:us-east-1:1:profile/TEST');
      assert.equal(payload.systemPrompt, undefined);
      assert.equal(payload.inferenceConfig?.maxTokens, 32_000);
    } finally {
      closeDatabase(db);
    }
  });

  it('streams the same turn as OpenAI chunks', async () => {
    upstreamStatus = 200;
    const { app, db } = setup();
    try {
      const response = await app.request('http://localhost/v1/chat/completions', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          model: 'claude-sonnet-4.5',
          messages: [{ role: 'user', content: 'ping' }],
          stream: true,
        }),
      });
      assert.equal(response.status, 200);
      const text = await response.text();
      assert.match(text, /"content":"pong"/);
      assert.match(text, /"finish_reason":"stop"/);
      assert.match(text, /data: \[DONE\]/);
    } finally {
      closeDatabase(db);
    }
  });

  it('serves the Responses lane through the same adapter', async () => {
    upstreamStatus = 200;
    const { app, db } = setup();
    try {
      const response = await app.request('http://localhost/v1/responses', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'claude-sonnet-4.5', input: 'ping' }),
      });
      assert.equal(response.status, 200);
      const body = (await response.json()) as {
        object?: string;
        output?: Array<{ content?: Array<{ type?: string; text?: string }> }>;
      };
      assert.equal(body.object, 'response');
      assert.equal(body.output?.[0]?.content?.find((part) => part.type === 'output_text')?.text, 'pong');
    } finally {
      closeDatabase(db);
    }
  });

  it('completes a Google sign-in through Kiro’s social device flow', async () => {
    upstreamStatus = 200;
    const { app, db } = setup();
    try {
      const start = await app.request('http://localhost/v1/oauth/kiro/social/start', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ provider: 'google' }),
      });
      assert.equal(start.status, 200);
      const started = (await start.json()) as {
        sessionId: string;
        userCode: string;
        verificationUrl: string;
      };
      assert.equal(started.userCode, 'ABCD-EFGH');
      assert.match(started.verificationUrl, /user_code=ABCD-EFGH/);

      const polled = await app.request(`http://localhost/v1/oauth/kiro/session/${started.sessionId}`);
      assert.equal(polled.status, 200);
      const body = (await polled.json()) as {
        status: string;
        connection?: { credentialAuthMethod?: string; providerId: string };
      };
      assert.equal(body.status, 'connected');
      assert.equal(body.connection?.providerId, 'kiro');
      assert.equal(body.connection?.credentialAuthMethod, 'google');
    } finally {
      closeDatabase(db);
    }
  });

  it('serves the Anthropic Messages lane through the same adapter', async () => {
    upstreamStatus = 200;
    const { app, db } = setup();
    try {
      const response = await app.request('http://localhost/v1/messages', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          model: 'claude-sonnet-4.5',
          max_tokens: 64,
          messages: [{ role: 'user', content: 'ping' }],
        }),
      });
      assert.equal(response.status, 200);
      const body = (await response.json()) as {
        type?: string;
        content?: Array<{ type?: string; text?: string }>;
      };
      assert.equal(body.type, 'message');
      assert.equal(body.content?.find((part) => part.type === 'text')?.text, 'pong');
    } finally {
      closeDatabase(db);
    }
  });

  it('streams a tool call as an Anthropic tool_use block', async () => {
    upstreamStatus = 200;
    toolMode = true;
    const { app, db } = setup();
    try {
      const response = await app.request('http://localhost/v1/messages', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          model: 'claude-sonnet-4.5',
          max_tokens: 64,
          stream: true,
          messages: [{ role: 'user', content: 'look it up' }],
          tools: [
            {
              name: 'lookup',
              description: 'lookup',
              input_schema: { type: 'object', properties: { q: { type: 'string' } } },
            },
          ],
        }),
      });
      assert.equal(response.status, 200);
      const text = await response.text();
      assert.match(text, /"type":"tool_use"/);
      assert.match(text, /"name":"lookup"/);
      assert.match(text, /input_json_delta/);
      assert.match(text, /"stop_reason":"tool_use"/);
    } finally {
      toolMode = false;
      closeDatabase(db);
    }
  });

  it('streams a tool call as a Responses function_call item', async () => {
    upstreamStatus = 200;
    toolMode = true;
    const { app, db } = setup();
    try {
      const response = await app.request('http://localhost/v1/responses', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          model: 'claude-sonnet-4.5',
          input: 'look it up',
          stream: true,
          tools: [
            {
              type: 'function',
              name: 'lookup',
              description: 'lookup',
              parameters: { type: 'object', properties: { q: { type: 'string' } } },
            },
          ],
        }),
      });
      assert.equal(response.status, 200);
      const text = await response.text();
      assert.match(text, /"type":"function_call"/);
      assert.match(text, /response\.function_call_arguments\.delta/);
      assert.match(text, /"name":"lookup"/);
      assert.match(text, /response\.completed/);
    } finally {
      toolMode = false;
      closeDatabase(db);
    }
  });

  it('refreshes the live catalog and reports it as the connection models', async () => {
    const { app, db, connection } = setup();
    try {
      const response = await app.request(`http://localhost/v1/connections/${connection.id}/models/refresh`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      });
      assert.equal(response.status, 200);
      const body = (await response.json()) as { connection: { modelIds: string[] } };
      assert.ok(body.connection.modelIds.includes('claude-sonnet-4.5'));
      assert.ok(body.connection.modelIds.includes('glm-5-thinking-agentic'), JSON.stringify(body.connection.modelIds));
    } finally {
      closeDatabase(db);
    }
  });

  it('reports a real provider failure instead of a fake completion', async () => {
    upstreamStatus = 400;
    const { app, db } = setup();
    try {
      const response = await app.request('http://localhost/v1/chat/completions', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'claude-sonnet-4.5', messages: [{ role: 'user', content: 'ping' }] }),
      });
      assert.equal(response.status, 502);
      const body = (await response.json()) as { error?: { code?: string; providerMessage?: string } };
      assert.equal(body.error?.code, 'PROVIDER_ERROR');
      assert.match(body.error?.providerMessage ?? '', /REQUEST_BODY_INVALID/, JSON.stringify(body));
    } finally {
      upstreamStatus = 200;
      closeDatabase(db);
    }
  });
});
