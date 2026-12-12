import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { after, before, describe, it } from 'node:test';
import type { ChatCompletionRequest } from '@omnihilbras/contract';
import {
  beginCodexSignIn,
  CODEX_CLIENT_ID,
  codexAccountInfo,
  codexIdentityHeaders,
  createCodexAdapter,
  exchangeCodexCode,
  listCodexModels,
  refreshCodexToken,
  toCodexRequest,
} from '../src/index.ts';

let server: ReturnType<typeof createServer>;
let port = 0;
let seenHeaders: Record<string, string | string[] | undefined> = {};
let seenBody = '';

before(async () => {
  server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      seenBody = Buffer.concat(chunks).toString('utf8');
      seenHeaders = request.headers;
      if (request.url === '/token') {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ access_token: 'new-access', refresh_token: 'new-refresh', expires_in: 3600 }));
        return;
      }
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.write('data: {"type":"response.output_text.delta","delta":"hel"}\n\n');
      response.write('data: {"type":"response.output_text.delta","delta":"lo"}\n\n');
      response.write(
        'data: {"type":"response.output_item.done","item":{"type":"function_call","call_id":"c1","name":"lookup","arguments":"{\\"q\\":\\"x\\"}"}}\n\n',
      );
      response.write(
        'data: {"type":"response.completed","response":{"id":"r1","usage":{"input_tokens":2,"output_tokens":3,"total_tokens":5}}}\n\n',
      );
      response.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  port = typeof address === 'object' && address !== null ? address.port : 0;
});

after(async () => {
  await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
});

function baseUrl(): string {
  return `http://127.0.0.1:${port}/responses`;
}

function chat(overrides: Partial<ChatCompletionRequest> = {}): ChatCompletionRequest {
  return {
    model: 'gpt-6-sol',
    messages: [
      { role: 'system', content: 'be brief' },
      { role: 'user', content: 'hello' },
    ],
    ...overrides,
  } as ChatCompletionRequest;
}

describe('Codex request', () => {
  it('forces stream/store and strips unsupported schema patterns', () => {
    const body = toCodexRequest(
      chat({
        metadata: { session_id: 'sess-1' },
        tools: [
          {
            type: 'function',
            function: {
              name: 'lookup',
              parameters: {
                type: 'object',
                properties: { q: { type: 'string', pattern: '^\\p{Cc}+$' }, good: { type: 'string', pattern: '^a+$' } },
              },
            },
          },
        ],
      }) as ChatCompletionRequest,
      'gpt-5.6-sol',
    );
    assert.equal(body.stream, true);
    assert.equal(body.store, false);
    assert.equal(body.prompt_cache_key, 'sess-1');
    assert.equal(body.instructions, 'be brief');
    assert.deepEqual(body.reasoning, { effort: 'low', summary: 'auto' });
    assert.deepEqual(body.include, ['reasoning.encrypted_content']);
    const tools = body.tools as Array<{ name: string; parameters: Record<string, unknown> }>;
    const first = tools[0];
    assert.ok(first);
    const properties = (first.parameters as { properties: Record<string, Record<string, unknown>> }).properties;
    assert.equal(properties.q?.pattern, undefined);
    assert.equal(properties.good?.pattern, '^a+$');
  });

  it('moves tools and instructions into the Lite input prefix', () => {
    const body = toCodexRequest(
      chat({
        tools: [{ type: 'function', function: { name: 'lookup', parameters: { type: 'object' } } }],
        tool_choice: 'required',
      }),
      'gpt-6-sol',
    );
    const input = body.input as Array<Record<string, unknown>>;
    const prefix = input[0];
    assert.equal(prefix?.type, 'additional_tools');
    assert.equal(prefix?.role, 'developer');
    assert.deepEqual(body.reasoning, { effort: 'medium', summary: 'auto', context: 'all_turns' });
    assert.equal(body.parallel_tool_calls, false);
    assert.equal(body.tool_choice, 'required');
    assert.equal(body.tools, undefined);
  });
});

describe('Codex auth', () => {
  it('builds the CLI authorize URL with PKCE and state', () => {
    const signIn = beginCodexSignIn();
    const url = new URL(signIn.authorizeUrl);
    assert.equal(url.origin, 'https://auth.openai.com');
    assert.equal(url.searchParams.get('client_id'), CODEX_CLIENT_ID);
    assert.equal(url.searchParams.get('redirect_uri'), 'http://localhost:1455/auth/callback');
    assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
    assert.equal(url.searchParams.get('originator'), 'codex_cli_rs');
    assert.equal(url.searchParams.get('state'), signIn.state);
    assert.ok(signIn.codeVerifier.length >= 32);
  });

  it('reads the ChatGPT account and plan from the id token', () => {
    const payload = {
      email: 'user@example.test',
      'https://api.openai.com/auth': { chatgpt_account_id: 'acct_1', chatgpt_plan_type: 'plus' },
    };
    const token = `h.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.s`;
    assert.deepEqual(codexAccountInfo({ idToken: token }), {
      accountId: 'acct_1',
      planType: 'plus',
      email: 'user@example.test',
    });
  });

  it('reads the account catalog with Lite flags', async () => {
    const entries = await listCodexModels(
      { accessToken: 'token', chatgptAccountId: 'acct' },
      {
        fetchImpl: (async () =>
          new Response(JSON.stringify({ models: [{ slug: 'gpt-6-luna', use_responses_lite: true }] }), {
            status: 200,
          })) as typeof fetch,
      },
    );
    assert.deepEqual(entries, [{ id: 'gpt-6-luna', responsesLite: true }]);
  });

  it('exchanges a code as a form and refreshes as JSON', async () => {
    const tokens = await exchangeCodexCode('code-1', 'verifier-1', 'http://localhost:1455/auth/callback', {
      tokenUrl: `http://127.0.0.1:${port}/token`,
    });
    assert.equal(tokens.accessToken, 'new-access');
    assert.equal(tokens.refreshToken, 'new-refresh');
    assert.match(seenBody, /grant_type=authorization_code/);
    assert.match(seenBody, /code_verifier=verifier-1/);

    const refreshed = await refreshCodexToken('old-refresh', { tokenUrl: `http://127.0.0.1:${port}/token` });
    assert.equal(refreshed?.accessToken, 'new-access');
    assert.deepEqual(JSON.parse(seenBody), {
      client_id: CODEX_CLIENT_ID,
      grant_type: 'refresh_token',
      refresh_token: 'old-refresh',
    });
  });
});

describe('Codex adapter', () => {
  it('sends identity/account headers and aggregates the SSE turn', async () => {
    const adapter = createCodexAdapter();
    const target = {
      providerId: 'codex',
      baseUrl: baseUrl(),
      headers: codexIdentityHeaders('9.9.9'),
      credential: { accessToken: 'token-1', chatgptAccountId: 'acct_1' },
    };
    const chunks = [];
    for await (const chunk of adapter.streamChat(chat(), target, 'gpt-5.6-sol')) chunks.push(chunk);
    assert.equal(chunks.map((chunk) => chunk.choices[0]?.delta.content ?? '').join(''), 'hello');
    assert.equal(chunks.at(-1)?.choices[0]?.finish_reason, 'tool_calls');
    assert.equal(chunks.at(-1)?.usage?.total_tokens, 5);

    assert.equal(seenHeaders.originator, 'codex_cli_rs');
    assert.equal(seenHeaders['user-agent'], 'codex_cli_rs/9.9.9');
    assert.equal(seenHeaders.version, '9.9.9');
    assert.equal(seenHeaders['chatgpt-account-id'], 'acct_1');
    assert.equal(seenHeaders.authorization, 'Bearer token-1');
    assert.equal(typeof seenHeaders.session_id, 'string');
    const body = JSON.parse(seenBody) as Record<string, unknown>;
    assert.equal(body.model, 'gpt-5.6-sol');
    assert.equal(body.stream, true);
    assert.equal(body.store, false);

    const aggregate = await adapter.chat(chat(), target, 'gpt-5.6-sol');
    assert.equal(aggregate.choices[0]?.message.content, 'hello');
    assert.equal(aggregate.choices[0]?.message.tool_calls?.[0]?.function.name, 'lookup');
    assert.equal(aggregate.choices[0]?.finish_reason, 'tool_calls');
  });
});
