import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { after, before, describe, it } from 'node:test';
import type { ChatCompletionRequest } from '@omnihilbras/contract';
import {
  beginKiroSocialDeviceSignIn,
  listKiroProfiles,
  pollKiroSocialDeviceSignIn,
  refreshKiroCredential,
} from '../src/auth/kiro.ts';
import { buildKiroTurns, canonicalizeKiroConversation, normalizeKiroToolSpecs } from '../src/kiro/conversation.ts';
import { crc32, EventStreamDecoder, encodeEventFrame } from '../src/kiro/eventstream.ts';
import { kiroRequestHeaders, streamKiro } from '../src/kiro/executor.ts';
import { listKiroModels, normalizeKiroModelId, resolveKiroModel } from '../src/kiro/models.ts';
import { buildKiroRequest } from '../src/kiro/request.ts';
import { KiroStreamError, KiroStreamTranslator } from '../src/kiro/response.ts';
import { planKiroThinking } from '../src/kiro/thinking.ts';
import { clearKiroVersionCache, kiroClientVersion, kiroIdentity } from '../src/kiro/version.ts';

// The version feed is a network call; tests pin a version so they stay deterministic and offline.
process.env.OMNIHILBRAS_KIRO_IDE_VERSION ??= '1.7.2';

function request(overrides: Partial<ChatCompletionRequest> = {}): ChatCompletionRequest {
  return {
    model: 'claude-sonnet-4.5',
    messages: [{ role: 'user', content: 'hello' }],
    ...overrides,
  } as ChatCompletionRequest;
}

describe('Kiro EventStream codec', () => {
  it('decodes a frame split across chunks', () => {
    const frame = encodeEventFrame({ ':event-type': 'assistantResponseEvent' }, { content: 'hi' });
    const decoder = new EventStreamDecoder();
    assert.equal(decoder.push(frame.subarray(0, 5)).length, 0);
    const frames = decoder.push(frame.subarray(5));
    assert.equal(frames.length, 1);
    assert.equal(frames[0]?.headers[':event-type'], 'assistantResponseEvent');
    assert.deepEqual(frames[0]?.payload, { content: 'hi' });
    decoder.finish();
  });

  it('rejects a corrupted CRC and a truncated frame', () => {
    const frame = encodeEventFrame({ ':event-type': 'x' }, { a: 1 });
    const corrupt = frame.slice();
    corrupt[corrupt.length - 1] = (corrupt[corrupt.length - 1] ?? 0) ^ 0xff;
    assert.throws(() => new EventStreamDecoder().push(corrupt), /CRC mismatch/);

    const decoder = new EventStreamDecoder();
    decoder.push(frame.subarray(0, frame.length - 2));
    assert.throws(() => decoder.finish(), /truncated/);
  });

  it('computes the standard CRC32 value', () => {
    assert.equal(crc32(new TextEncoder().encode('123456789')), 0xcbf43926);
  });
});

describe('Kiro model ids', () => {
  it('folds Anthropic snapshots and dash spellings', () => {
    assert.equal(normalizeKiroModelId('claude-sonnet-4-5-20250929'), 'claude-sonnet-4.5');
    assert.equal(normalizeKiroModelId('claude-opus-4-5-20251101'), 'claude-opus-4.5');
    assert.equal(normalizeKiroModelId('MiniMax-M2.5'), 'minimax-m2.5');
    assert.equal(normalizeKiroModelId('claude-opus-5.5'), 'claude-opus-5.5');
  });

  it('strips synthetic suffixes and reports them', () => {
    assert.deepEqual(resolveKiroModel('claude-sonnet-4-5-20250929-thinking-agentic'), {
      upstream: 'claude-sonnet-4.5',
      thinking: true,
      agentic: true,
    });
  });
});

describe('Kiro conversation', () => {
  it('builds a user-first, user-last conversation', () => {
    const { turns, repairs } = buildKiroTurns(
      [
        { role: 'system', content: 'be terse' },
        { role: 'user', content: 'hello' },
        { role: 'assistant', content: 'hi' },
        { role: 'user', content: 'again' },
      ],
      'claude-sonnet-4.5',
    );
    const current = turns[turns.length - 1] as { userInputMessage: { content: string } };
    const canonical = canonicalizeKiroConversation({
      history: turns.slice(0, -1),
      currentMessage: current as never,
      modelId: 'claude-sonnet-4.5',
      repairs,
    });
    assert.equal(canonical.valid, true);
    assert.equal(canonical.history.length, 2);
    assert.match(JSON.stringify(canonical.history[0]), /<instructions>/);
    assert.equal(
      canonical.history[0] && 'userInputMessage' in canonical.history[0]
        ? canonical.history[0].userInputMessage.content
        : '',
      '<instructions>\nbe terse\n</instructions>\n\nhello',
    );
  });

  it('keeps a complete tool pair structured and flattens a missing result', () => {
    const { turns } = buildKiroTurns(
      [
        { role: 'user', content: 'search' },
        {
          role: 'assistant',
          content: '',
          tool_calls: [
            { id: 't1', type: 'function', function: { name: 'search', arguments: '{"q":"a"}' } },
            { id: 't2', type: 'function', function: { name: 'search', arguments: '{"q":"b"}' } },
          ],
        },
        { role: 'tool', tool_call_id: 't1', content: 'one' },
        { role: 'user', content: 'continue' },
      ],
      'claude-sonnet-4.5',
    );
    const specs = normalizeKiroToolSpecs([
      {
        type: 'function',
        function: {
          name: 'search',
          description: 's',
          parameters: { type: 'object', properties: { q: { type: 'string' } } },
        },
      },
    ]).specs;
    const current = turns[turns.length - 1] as never;
    const canonical = canonicalizeKiroConversation({
      history: turns.slice(0, -1),
      currentMessage: current,
      modelId: 'claude-sonnet-4.5',
      toolSpecs: specs,
    });
    assert.equal(canonical.valid, true);
    assert.equal(canonical.repairs.missingResults, 1);
    const assistant = canonical.history.find((turn) => 'assistantResponseMessage' in turn);
    assert.equal(
      assistant && 'assistantResponseMessage' in assistant ? assistant.assistantResponseMessage.toolUses?.length : 0,
      1,
    );
    assert.match(JSON.stringify(assistant), /\[Tool call: search/);
  });

  it('uses "Tool results provided." for a result-only turn', () => {
    const { turns } = buildKiroTurns(
      [
        { role: 'user', content: 'hello' },
        {
          role: 'assistant',
          content: 'calling',
          tool_calls: [{ id: 't1', type: 'function', function: { name: 'x', arguments: '{}' } }],
        },
        { role: 'tool', tool_call_id: 't1', content: 'result' },
      ],
      'claude-sonnet-4.5',
    );
    const current = turns[turns.length - 1] as { userInputMessage: { content: string } };
    assert.equal(current.userInputMessage.content, 'Tool results provided.');
    assert.doesNotMatch(current.userInputMessage.content, /\bcontinue\b/);
  });

  it('sanitizes tool names and keeps a reverse map', () => {
    const { specs, nameMap } = normalizeKiroToolSpecs([
      { type: 'function', function: { name: 'my.tool/search', description: 'd', parameters: {} } },
    ]);
    assert.equal(specs[0]?.toolSpecification.name, 'my_tool_search');
    assert.equal(nameMap.get('my.tool/search'), 'my_tool_search');
  });
});

describe('Kiro request payload', () => {
  it('builds the minimal conversationState', () => {
    const built = buildKiroRequest(request(), 'claude-sonnet-4.5', { authMethod: 'builder-id' }, 'conn');
    assert.ok(built);
    assert.equal(built.payload.conversationState.chatTriggerType, 'MANUAL');
    assert.equal(built.payload.conversationState.currentMessage.userInputMessage.origin, 'AI_EDITOR');
    assert.equal(built.payload.conversationState.currentMessage.userInputMessage.modelId, 'claude-sonnet-4.5');
    assert.equal(built.payload.inferenceConfig?.maxTokens, 32_000);
    assert.equal(built.payload.profileArn, 'arn:aws:codewhisperer:us-east-1:638616132270:profile/AAAACCCCXXXX');
    assert.equal('systemPrompt' in built.payload, false);
  });

  it('does not attach a shared profile ARN to an API key', () => {
    const built = buildKiroRequest(request(), 'claude-sonnet-4.5', { authMethod: 'api_key' }, 'conn');
    assert.ok(built);
    assert.equal(built.payload.profileArn, undefined);
  });

  it('injects the legacy thinking tag for a -thinking model', () => {
    const built = buildKiroRequest(request(), 'claude-sonnet-4.5-thinking', { authMethod: 'builder-id' });
    assert.ok(built);
    assert.match(
      built.payload.conversationState.currentMessage.userInputMessage.content,
      /<thinking_mode>enabled<\/thinking_mode>/,
    );
  });

  it('uses native effort fields for newer models', () => {
    const body = request({
      model: 'claude-sonnet-5',
      ...({ output_config: { effort: 'high' } } as object),
    });
    const built = buildKiroRequest(body, 'claude-sonnet-5', { authMethod: 'builder-id' });
    assert.ok(built);
    assert.deepEqual(built.payload.additionalModelRequestFields, {
      thinking: { type: 'adaptive', display: 'summarized' },
      output_config: { effort: 'high' },
    });
    assert.doesNotMatch(built.payload.conversationState.currentMessage.userInputMessage.content, /thinking_mode/);
  });

  it('maps GPT effort to a reasoning object', () => {
    const body = request({ model: 'gpt-5.6-sol', ...({ reasoning_effort: 'low' } as object) });
    const built = buildKiroRequest(body, 'gpt-5.6-sol', { authMethod: 'builder-id' });
    assert.deepEqual(built?.payload.additionalModelRequestFields, { reasoning: { effort: 'low' } });
  });

  it('withholds tool specs and says so for tool_choice none', () => {
    const body = request({
      tools: [{ type: 'function', function: { name: 'search', description: 'd', parameters: {} } }],
      tool_choice: 'none',
    });
    const built = buildKiroRequest(body, 'claude-sonnet-4.5', { authMethod: 'builder-id' });
    assert.ok(built);
    assert.equal(
      built.payload.conversationState.currentMessage.userInputMessage.userInputMessageContext?.tools,
      undefined,
    );
    assert.match(built.payload.conversationState.currentMessage.userInputMessage.content, /Do not call any tools/);
  });

  it('asks for at least one call when tool_choice is required', () => {
    const body = request({
      tools: [{ type: 'function', function: { name: 'search', description: 'd', parameters: {} } }],
      tool_choice: 'required',
    });
    const built = buildKiroRequest(body, 'claude-sonnet-4.5', { authMethod: 'builder-id' });
    assert.ok(built);
    const context = built.payload.conversationState.currentMessage.userInputMessage.userInputMessageContext;
    assert.equal(context?.tools?.length, 1);
    assert.match(built.payload.conversationState.currentMessage.userInputMessage.content, /at least one/);
  });

  it('names a forced tool by its sanitized name', () => {
    const body = request({
      tools: [{ type: 'function', function: { name: 'my.tool/search', description: 'd', parameters: {} } }],
      tool_choice: { type: 'function', function: { name: 'my.tool/search' } },
    });
    const built = buildKiroRequest(body, 'claude-sonnet-4.5', { authMethod: 'builder-id' });
    assert.ok(built);
    assert.match(
      built.payload.conversationState.currentMessage.userInputMessage.content,
      /Call the tool "my_tool_search"/,
    );
  });
});

describe('Kiro client version', () => {
  it('reads currentRelease from the update feed and caches it', async () => {
    clearKiroVersionCache();
    let calls = 0;
    const fetchImpl = (async () => {
      calls++;
      return new Response(JSON.stringify({ currentRelease: '1.8.0' }), { status: 200 });
    }) as typeof fetch;
    assert.equal(await kiroClientVersion({ fetchImpl, env: {} }), '1.8.0');
    assert.equal(await kiroClientVersion({ fetchImpl, env: {} }), '1.8.0');
    assert.equal(calls, 1);
    clearKiroVersionCache();
  });

  it('honours the operator override and falls back to the pin', async () => {
    clearKiroVersionCache();
    assert.equal(await kiroClientVersion({ env: { OMNIHILBRAS_KIRO_IDE_VERSION: 'KiroIDE-9.9.9' } }), '9.9.9');
    clearKiroVersionCache();
    const bad = (async () => new Response(JSON.stringify({ currentRelease: 'nope' }), { status: 200 })) as typeof fetch;
    assert.equal(await kiroClientVersion({ fetchImpl: bad, env: {} }), '1.7.2');
    clearKiroVersionCache();
  });

  it('builds the identity token Kiro gates on', () => {
    assert.deepEqual(kiroIdentity('1.7.2'), {
      userAgent: 'aws-sdk-js/3.0.0 KiroIDE-1.7.2',
      amzUserAgent: 'aws-sdk-js/3.0.0 KiroIDE-1.7.2',
    });
  });
});

describe('Kiro thinking plan', () => {
  it('clamps xhigh on a 4.6 model', () => {
    assert.equal(planKiroThinking({ output_config: { effort: 'xhigh' } }, 'claude-opus-4.6', false).effort, 'high');
  });

  it('disables on none', () => {
    assert.deepEqual(planKiroThinking({ reasoning_effort: 'none' }, 'claude-sonnet-5', true), { promptPrefix: '' });
  });
});

describe('Kiro response mapping', () => {
  const translator = (): KiroStreamTranslator => new KiroStreamTranslator({ model: 'claude-sonnet-4.5' });

  it('maps text, reasoning, tools and finish', () => {
    const t = translator();
    const chunks = [
      ...t.push({ headers: { ':event-type': 'reasoningContentEvent' }, payload: { text: 'think' } }),
      ...t.push({ headers: { ':event-type': 'assistantResponseEvent' }, payload: { content: 'hi' } }),
      ...t.push({
        headers: { ':event-type': 'toolUseEvent' },
        payload: { name: 'search', toolUseId: 't1', input: '{"q":' },
      }),
      ...t.push({
        headers: { ':event-type': 'toolUseEvent' },
        payload: { name: 'search', toolUseId: 't1', input: '"x"}' },
      }),
      ...t.push({ headers: { ':event-type': 'messageStopEvent' }, payload: { stopReason: 'tool_use' } }),
    ];
    const final = t.finish();
    assert.equal(
      chunks.some((chunk) => chunk.choices[0]?.delta.reasoning_content === 'think'),
      true,
    );
    assert.equal(
      chunks.some((chunk) => chunk.choices[0]?.delta.content === 'hi'),
      true,
    );
    const args = final
      .flatMap((chunk) => chunk.choices[0]?.delta.tool_calls ?? [])
      .map((call) => call.function?.arguments ?? '')
      .join('');
    assert.equal(args, '{"q":"x"}');
    assert.equal(final.at(-1)?.choices[0]?.finish_reason, 'tool_calls');
  });

  it('strips an inline thinking block split across frames', () => {
    const t = translator();
    const first = t.push({
      headers: { ':event-type': 'assistantResponseEvent' },
      payload: { content: '<thinking>secret' },
    });
    const second = t.push({
      headers: { ':event-type': 'assistantResponseEvent' },
      payload: { content: ' stuff</thinking>answer' },
    });
    assert.equal(
      first.some((chunk) => (chunk.choices[0]?.delta.content ?? '').includes('secret')),
      false,
    );
    assert.equal(
      second.some((chunk) => chunk.choices[0]?.delta.content === 'answer'),
      true,
    );
  });

  it('fails closed on a refusal', () => {
    const t = translator();
    t.push({ headers: { ':event-type': 'assistantResponseEvent' }, payload: { content: 'partial' } });
    t.push({ headers: { ':event-type': 'messageStopEvent' }, payload: { stopReason: 'content_filtered' } });
    assert.throws(
      () => t.finish(),
      (error: unknown) => error instanceof KiroStreamError && error.code === 'kiro_terminal_refusal',
    );
  });

  it('closes as length when truncation follows output', () => {
    const t = translator();
    t.push({ headers: { ':event-type': 'assistantResponseEvent' }, payload: { content: 'long answer' } });
    t.push({ headers: { ':event-type': 'messageStopEvent' }, payload: { stopReason: 'max_tokens' } });
    const final = t.finish();
    assert.equal(final.at(-1)?.choices[0]?.finish_reason, 'length');
  });

  it('rejects an ellipsis-only final', () => {
    const t = translator();
    t.push({ headers: { ':event-type': 'assistantResponseEvent' }, payload: { content: '...' } });
    t.push({ headers: { ':event-type': 'messageStopEvent' }, payload: { stopReason: 'end_turn' } });
    assert.throws(
      () => t.finish(),
      (error: unknown) => error instanceof KiroStreamError && error.code === 'kiro_ellipsis',
    );
  });
});

describe('Kiro catalog', () => {
  it('expands variants and caches by credential', async () => {
    let calls = 0;
    const fetchImpl = (async () => {
      calls++;
      return new Response(
        JSON.stringify({
          models: [
            {
              modelId: 'claude-sonnet-4.5',
              modelName: 'Sonnet 4.5',
              rateMultiplier: 1,
              tokenLimits: { maxInputTokens: 200000 },
            },
            { modelId: 'auto', modelName: 'Auto' },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }) as typeof fetch;
    const credential = {
      accessToken: 'token',
      authMethod: 'builder-id',
      profileArn: 'arn:aws:codewhisperer:us-east-1:1:profile/X',
    };
    const first = await listKiroModels(credential, { fetchImpl, force: true });
    assert.ok(first);
    assert.equal(first.models.filter((model) => model.upstreamId === 'claude-sonnet-4.5').length, 4);
    assert.equal(first.models.filter((model) => model.upstreamId === 'auto').length, 2);
    // A cached read must not call fetch again.
    const before = calls;
    await listKiroModels(credential, { fetchImpl });
    assert.equal(calls, before);
  });

  it('refreshes once on 401', async () => {
    let catalogCalls = 0;
    const fetchImpl = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('/ListAvailableModels')) {
        catalogCalls++;
        if (catalogCalls === 1) return new Response('unauthorized', { status: 401 });
        return new Response(JSON.stringify({ models: [{ modelId: 'glm-5' }] }), { status: 200 });
      }
      // Social refresh endpoint.
      return new Response(JSON.stringify({ accessToken: 'new', refreshToken: 'r2', expiresIn: 3600 }), { status: 200 });
    }) as typeof fetch;
    const result = await listKiroModels(
      { accessToken: 'old', refreshToken: 'r1', authMethod: 'google' },
      { fetchImpl, force: true },
    );
    assert.ok(result);
    assert.equal(result.refreshed?.accessToken, 'new');
    assert.equal(catalogCalls, 2);
  });
});

describe('Kiro auth helpers', () => {
  it('resolves a profile ARN from ListAvailableProfiles', async () => {
    const fetchImpl = (async () =>
      new Response(JSON.stringify({ profiles: [{ arn: 'arn:aws:codewhisperer:us-east-1:1:profile/ABC' }] }), {
        status: 200,
      })) as typeof fetch;
    assert.equal(await listKiroProfiles('token', { fetchImpl }), 'arn:aws:codewhisperer:us-east-1:1:profile/ABC');
  });

  it('starts and polls the social device grant', async () => {
    const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      calls.push({ url, body });
      if (url.endsWith('/oauth/device/authorization')) {
        return new Response(
          JSON.stringify({
            deviceCode: 'dev',
            userCode: 'ABCD-EFGH',
            verificationUriComplete: 'https://example.test/login?user_code=ABCD-EFGH',
            intervalInMilliseconds: 1000,
            expiresInMilliseconds: 600000,
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ accessToken: 's-access', refreshToken: 's-refresh', expiresIn: 60 }), {
        status: 200,
      });
    }) as typeof fetch;

    const start = await beginKiroSocialDeviceSignIn('google', { fetchImpl });
    assert.equal(start.userCode, 'ABCD-EFGH');
    assert.equal(start.intervalSeconds, 1);
    assert.equal(start.expiresIn, 600);
    assert.equal(calls[0]?.body.clientId, 'kiro-cli');
    assert.equal(calls[0]?.body.loginProvider, 'Google');

    const poll = await pollKiroSocialDeviceSignIn(start.deviceCode, { fetchImpl });
    assert.equal(poll.status, 'connected');
    assert.equal(poll.status === 'connected' ? poll.accessToken : '', 's-access');
    assert.equal(calls[1]?.body.deviceCode, 'dev');
    assert.equal(calls[1]?.body.clientId, 'kiro-cli');
  });

  it('treats a pending social poll as progress', async () => {
    const fetchImpl = (async () =>
      new Response(JSON.stringify({ error: 'authorization_pending' }), { status: 400 })) as typeof fetch;
    assert.deepEqual(await pollKiroSocialDeviceSignIn('dev', { fetchImpl }), { status: 'pending' });
  });

  it('keeps the profile ARN through a refresh', async () => {
    const fetchImpl = (async () =>
      new Response(JSON.stringify({ accessToken: 'new', refreshToken: 'r2', expiresIn: 60 }), {
        status: 200,
      })) as typeof fetch;
    const next = await refreshKiroCredential(
      { accessToken: 'old', refreshToken: 'r1', authMethod: 'google', profileArn: 'arn:keep' },
      { fetchImpl },
    );
    assert.equal(next?.profileArn, 'arn:keep');
    assert.equal(next?.accessToken, 'new');
  });
});

describe('Kiro executor', () => {
  let server: ReturnType<typeof createServer>;
  let base = '';
  let status = 200;
  let requiredToken: string | null = null;

  before(async () => {
    server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        if (requiredToken && req.headers.authorization !== `Bearer ${requiredToken}`) {
          res.writeHead(401, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ message: 'expired' }));
          return;
        }
        if (status !== 200) {
          res.writeHead(status, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ message: 'Improperly formed request.', reason: 'REQUEST_BODY_INVALID' }));
          return;
        }
        const frames = [
          encodeEventFrame({ ':event-type': 'assistantResponseEvent' }, { content: 'Hello' }),
          encodeEventFrame({ ':event-type': 'messageStopEvent' }, { stopReason: 'end_turn' }),
        ];
        res.writeHead(200, { 'content-type': 'application/vnd.amazon.eventstream' });
        for (const frame of frames) res.write(Buffer.from(frame));
        res.end();
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('no port');
    base = `http://127.0.0.1:${address.port}/generateAssistantResponse`;
  });

  after(() => {
    server.close();
  });

  it('streams a turn through the selected endpoint', async () => {
    status = 200;
    const chunks = [];
    for await (const chunk of streamKiro(
      request(),
      {
        providerId: 'kiro',
        baseUrl: base,
        apiKey: 'token',
        credential: { accessToken: 'token', authMethod: 'builder-id' },
      },
      'claude-sonnet-4.5',
      { endpoints: [base], integrityGate: false },
    )) {
      chunks.push(chunk);
    }
    assert.equal(
      chunks.some((chunk) => chunk.choices[0]?.delta.content === 'Hello'),
      true,
    );
    assert.equal(chunks.at(-1)?.choices[0]?.finish_reason, 'stop');
  });

  it('refreshes once on 401 and retries with the new token', async () => {
    status = 200;
    requiredToken = 'new-token';
    let refreshes = 0;
    const chunks = [];
    for await (const chunk of streamKiro(
      request(),
      {
        providerId: 'kiro',
        baseUrl: base,
        apiKey: 'old-token',
        credential: { accessToken: 'old-token', refreshToken: 'refresh', authMethod: 'builder-id' },
        refresh: async () => {
          refreshes++;
          return { accessToken: 'new-token', refreshToken: 'refresh-2', authMethod: 'builder-id' };
        },
      },
      'claude-sonnet-4.5',
      { endpoints: [base], integrityGate: false },
    )) {
      chunks.push(chunk);
    }
    requiredToken = null;
    assert.equal(refreshes, 1);
    assert.equal(
      chunks.some((chunk) => chunk.choices[0]?.delta.content === 'Hello'),
      true,
    );
  });

  it('falls through a 400? no — 400 is terminal', async () => {
    status = 400;
    await assert.rejects(async () => {
      for await (const _chunk of streamKiro(
        request(),
        { providerId: 'kiro', baseUrl: base, apiKey: 'token', credential: { accessToken: 'token' } },
        'claude-sonnet-4.5',
        { endpoints: [base, base], integrityGate: false },
      )) {
        // consume
      }
    }, /400/);
  });

  it('sends the auth-specific headers', () => {
    const apiKey = kiroRequestHeaders(
      { accessToken: 'key', authMethod: 'api_key', profileArn: 'arn:x' },
      'https://q.us-east-1.amazonaws.com/generateAssistantResponse',
      '1.7.2',
    );
    assert.equal(apiKey.TokenType, 'API_KEY');
    assert.equal(apiKey['X-Amz-Target'], undefined);
    assert.equal(apiKey['x-amzn-codewhisperer-profile-arn'], 'arn:x');
    assert.match(String(apiKey['user-agent']), /KiroIDE-1\.7\.2/);
    const cw = kiroRequestHeaders(
      { accessToken: 'key', authMethod: 'api_key' },
      'https://codewhisperer.us-east-1.amazonaws.com/generateAssistantResponse',
      '1.7.2',
    );
    assert.equal(cw['X-Amz-Target'], 'AmazonCodeWhispererStreamingService.GenerateAssistantResponse');
  });
});
