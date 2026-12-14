import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ChatCompletionRequest, ChatCompletionResponse, Usage } from '@omnihilbras/contract';
import { createApiKey, listUsage } from '@omnihilbras/core';
import {
  MapModelRouter,
  type ProviderAdapter,
  ProviderRequestError,
  type ProviderTarget,
} from '@omnihilbras/providers';
import { closeDatabase, migrate, openDatabase } from '@omnihilbras/state';
import { createApp } from '../src/app.ts';
import {
  type AutoRouterDeps,
  buildRouterPrompt,
  buildRoutingDigest,
  canServe,
  createAutoRouterAdapter,
  createPhaseRouterAdapter,
  parseRoleDecision,
} from '../src/auto-router.ts';
import type { VirtualModel } from '../src/virtual-models.ts';

const usage: Usage = { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 };

function completion(content: string, tokens: Usage = usage): ChatCompletionResponse {
  return {
    id: 'cmpl',
    object: 'chat.completion',
    created: 1,
    model: 'm',
    choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
    usage: tokens,
  };
}

function adapter(
  id: string,
  handler: (
    request: ChatCompletionRequest,
    target: { providerId: string },
    upstreamModel: string,
  ) => Promise<ChatCompletionResponse>,
): ProviderAdapter {
  return {
    id,
    chat: handler,
    async *streamChat(request, target, upstreamModel) {
      const response = await handler(request, target as { providerId: string }, upstreamModel);
      yield {
        id: 'chunk',
        object: 'chat.completion.chunk',
        created: 1,
        model: upstreamModel,
        choices: [
          {
            index: 0,
            delta: { content: response.choices[0]?.message.content ?? '' },
            finish_reason: 'stop',
          },
        ],
        usage: response.usage,
      };
    },
  };
}

function outerTarget(requestId: string, conversationId?: string): ProviderTarget {
  return {
    providerId: 'auto',
    baseUrl: '',
    requestId,
    endpoint: '/v1/chat/completions',
    ...(conversationId ? { conversationId } : {}),
  };
}

function model(overrides: Partial<VirtualModel> = {}): VirtualModel {
  return {
    id: 'oh/auto',
    name: 'Auto',
    enabled: true,
    strategy: 'router',
    targets: [],
    brain: {
      targets: [{ connectionId: 'conn-brain', upstreamModelId: 'brain-model', priority: 0, enabled: true }],
      maxTokens: 128,
    },
    roles: [
      {
        id: 'main',
        label: 'Main',
        description: 'General conversation.',
        enabled: true,
        targets: [{ connectionId: 'conn-main', upstreamModelId: 'main-model', priority: 0, enabled: true }],
      },
      {
        id: 'coder',
        label: 'Coder',
        description: 'Writes code.',
        enabled: true,
        targets: [{ connectionId: 'conn-coder', upstreamModelId: 'coder-model', priority: 0, enabled: true }],
      },
    ],
    defaultRole: 'main',
    digestMaxChars: 6000,
    createdAt: '2026-12-13T00:00:00.000Z',
    updatedAt: '2026-12-13T00:00:00.000Z',
    ...overrides,
  };
}

function setup() {
  const db = openDatabase(':memory:');
  migrate(db);
  const router = new MapModelRouter();
  const calls = { brain: 0, coder: 0, main: 0 };
  const brainAdapter = adapter('brain', async () => {
    calls.brain += 1;
    return completion('{"role":"coder"}');
  });
  const coderAdapter = adapter('coder', async () => {
    calls.coder += 1;
    return completion('code answer');
  });
  const mainAdapter = adapter('main', async () => {
    calls.main += 1;
    return completion('main answer');
  });
  router.set('brain-model', {
    providerId: 'brain-provider',
    baseUrl: '',
    connectionId: 'conn-brain',
    upstreamModel: 'brain-model',
    adapter: brainAdapter,
  });
  router.set('coder-model', {
    providerId: 'coder-provider',
    baseUrl: '',
    connectionId: 'conn-coder',
    upstreamModel: 'coder-model',
    modelMeta: { 'coder-model': { supportedParameters: ['tools', 'temperature'] } },
    adapter: coderAdapter,
  });
  router.set('main-model', {
    providerId: 'main-provider',
    baseUrl: '',
    connectionId: 'conn-main',
    upstreamModel: 'main-model',
    adapter: mainAdapter,
  });
  const deps: AutoRouterDeps = { router, db };
  return { db, router, deps, calls, brainAdapter, coderAdapter, mainAdapter };
}

describe('oh/auto routing engine', () => {
  it('builds a digest without tool transcripts and keeps the current request', () => {
    const digest = buildRoutingDigest(
      [
        { role: 'system', content: 'be concise' },
        { role: 'user', content: 'first task' },
        { role: 'assistant', content: 'first answer' },
        { role: 'tool', content: 'SECRET TOOL OUTPUT '.repeat(200) },
        { role: 'user', content: 'now write the parser' },
      ],
      800,
    );
    assert.match(digest, /SYSTEM:\nbe concise/);
    assert.match(digest, /CURRENT REQUEST:\nnow write the parser/);
    assert.doesNotMatch(digest, /SECRET TOOL OUTPUT/);
    assert.ok(digest.length <= 800);
  });

  it('parses JSON and bare role answers and rejects unknown ids', () => {
    assert.equal(parseRoleDecision('{"role":"coder"}', ['main', 'coder']), 'coder');
    assert.equal(parseRoleDecision('coder', ['main', 'coder']), 'coder');
    assert.equal(parseRoleDecision('{"role":"planner"}', ['main', 'coder']), undefined);
    assert.equal(parseRoleDecision('', ['main']), undefined);
  });

  it('builds a closed role prompt with the default', () => {
    const prompt = buildRouterPrompt(
      [
        { id: 'main', label: 'Main', description: 'General conversation.', enabled: true, targets: [] },
        { id: 'coder', label: 'Coder', description: 'Writes code.', enabled: true, targets: [] },
      ],
      'main',
    );
    assert.match(prompt, /- coder: Writes code\./);
    assert.match(prompt, /"main" when no specialist/);
  });

  it('rejects a role target that cannot carry the request', () => {
    const router = new MapModelRouter();
    router.set('coder-model', {
      providerId: 'coder',
      baseUrl: '',
      connectionId: 'conn-coder',
      upstreamModel: 'coder-model',
      modelMeta: { 'coder-model': { supportedParameters: ['temperature'] } },
    });
    const target = router.resolve('coder-model');
    assert.ok(target);
    assert.equal(canServe(target, { model: 'x', messages: [{ role: 'user', content: 'hi' }] }), true);
    assert.equal(
      canServe(target, {
        model: 'x',
        messages: [{ role: 'user', content: 'hi' }],
        tools: [{ type: 'function', function: { name: 'read', parameters: { type: 'object', properties: {} } } }],
      }),
      false,
    );
  });

  it('routes to the chosen specialist, records both calls, and attributes the target', async () => {
    const { db, deps, calls } = setup();
    try {
      const auto = createAutoRouterAdapter(model(), deps);
      const target = outerTarget('req-1');
      const response = await auto.chat(
        { model: 'oh/auto', messages: [{ role: 'user', content: 'write a function' }] },
        target,
        'oh/auto',
      );
      assert.equal(response.choices[0]?.message.content, 'code answer');
      assert.equal(calls.brain, 1);
      assert.equal(calls.coder, 1);
      assert.equal(target.providerId, 'coder-provider');
      assert.equal(target.role, 'coder');

      const rows = listUsage(db, { limit: 10 });
      // The adapter records the brain call itself; the client-facing row is written by the chat
      // route (covered by the integration test). The target mutation is what makes that row say
      // "coder-provider" instead of "auto".
      assert.equal(rows.length, 1);
      const brainRow = rows.find((row) => row.requestId === 'req-1:brain');
      assert.equal(brainRow?.providerId, 'brain-provider');
      assert.equal(brainRow?.meta?.slot, 'brain');
    } finally {
      closeDatabase(db);
    }
  });

  it('falls back to the default role when the brain fails', async () => {
    const { db, deps, router, calls, mainAdapter } = setup();
    try {
      const failing = adapter('brain', async () => {
        throw new ProviderRequestError('brain-provider', 500, 'down');
      });
      router.set('brain-model', {
        providerId: 'brain-provider',
        baseUrl: '',
        connectionId: 'conn-brain',
        upstreamModel: 'brain-model',
        adapter: failing,
      });
      const auto = createAutoRouterAdapter(model(), deps);
      const target = outerTarget('req-fail');
      const response = await auto.chat(
        { model: 'oh/auto', messages: [{ role: 'user', content: 'hello' }] },
        target,
        'oh/auto',
      );
      assert.equal(response.choices[0]?.message.content, 'main answer');
      assert.equal(calls.main, 1);
      assert.equal(target.role, 'main');
      assert.equal(target.routerFallback, 'brain-failed');
      assert.ok(mainAdapter);
    } finally {
      closeDatabase(db);
    }
  });

  it('drops a role the request cannot use and falls back', async () => {
    const { db, deps, router, calls } = setup();
    try {
      // Coder is tool-less, so with tools declared only main is a candidate.
      router.set('coder-model', {
        providerId: 'coder-provider',
        baseUrl: '',
        connectionId: 'conn-coder',
        upstreamModel: 'coder-model',
        modelMeta: { 'coder-model': { supportedParameters: ['temperature'] } },
        adapter: adapter('coder', async () => {
          throw new Error('must not be called');
        }),
      });
      const auto = createAutoRouterAdapter(model(), deps);
      const target = outerTarget('req-tools');
      const response = await auto.chat(
        {
          model: 'oh/auto',
          messages: [{ role: 'user', content: 'read the file' }],
          tools: [{ type: 'function', function: { name: 'read', parameters: { type: 'object', properties: {} } } }],
        },
        target,
        'oh/auto',
      );
      assert.equal(response.choices[0]?.message.content, 'main answer');
      assert.equal(calls.coder, 0);
      assert.equal(calls.main, 1);
      assert.equal(target.routerFallback, 'invalid-decision');
    } finally {
      closeDatabase(db);
    }
  });

  it('pins the specialist across a tool loop without calling the brain again', async () => {
    const { db, deps, calls } = setup();
    try {
      const auto = createAutoRouterAdapter(model(), deps);
      const target = outerTarget('req-loop', 'conv-1');
      await auto.chat({ model: 'oh/auto', messages: [{ role: 'user', content: 'write code' }] }, target, 'oh/auto');
      const second = await auto.chat(
        {
          model: 'oh/auto',
          messages: [
            { role: 'user', content: 'write code' },
            {
              role: 'assistant',
              content: '',
              tool_calls: [{ id: 'c1', type: 'function', function: { name: 'read', arguments: '{}' } }],
            },
            { role: 'tool', content: 'file contents', tool_call_id: 'c1' },
          ],
        },
        target,
        'oh/auto',
      );
      assert.equal(second.choices[0]?.message.content, 'code answer');
      assert.equal(calls.brain, 1);
      assert.equal(calls.coder, 2);
    } finally {
      closeDatabase(db);
    }
  });

  it('streams the specialist after the brain decides', async () => {
    const { db, deps } = setup();
    try {
      const auto = createAutoRouterAdapter(model(), deps);
      const target = outerTarget('req-stream');
      const chunks: string[] = [];
      for await (const chunk of auto.streamChat(
        { model: 'oh/auto', messages: [{ role: 'user', content: 'write code' }] },
        target,
        'oh/auto',
      )) {
        chunks.push(chunk.choices[0]?.delta.content ?? '');
      }
      assert.deepEqual(chunks, ['code answer']);
      assert.equal(target.role, 'coder');
    } finally {
      closeDatabase(db);
    }
  });
});

describe('plan / execute phase routing', () => {
  function phaseSetup() {
    const db = openDatabase(':memory:');
    migrate(db);
    const router = new MapModelRouter();
    const calls = { plan: 0, execute: 0 };
    router.set('plan-model', {
      providerId: 'plan-provider',
      baseUrl: '',
      connectionId: 'conn-plan',
      upstreamModel: 'plan-model',
      adapter: adapter('plan', async () => {
        calls.plan += 1;
        return completion('plan answer');
      }),
    });
    router.set('exec-model', {
      providerId: 'exec-provider',
      baseUrl: '',
      connectionId: 'conn-exec',
      upstreamModel: 'exec-model',
      adapter: adapter('exec', async () => {
        calls.execute += 1;
        return completion('exec answer');
      }),
    });
    const phaseModel: VirtualModel = {
      id: 'oh/planexec',
      name: 'Plan / execute',
      enabled: true,
      strategy: 'phase',
      targets: [],
      phases: {
        plan: [{ connectionId: 'conn-plan', upstreamModelId: 'plan-model', priority: 0, enabled: true }],
        execute: [{ connectionId: 'conn-exec', upstreamModelId: 'exec-model', priority: 0, enabled: true }],
      },
      defaultPhase: 'execute',
      createdAt: '2026-12-14T00:00:00.000Z',
      updatedAt: '2026-12-14T00:00:00.000Z',
    };
    return { db, router, calls, phaseModel, phase: createPhaseRouterAdapter(phaseModel, { router, db }) };
  }

  it('selects by model suffix, by header, and by default', async () => {
    const { db, calls, phase } = phaseSetup();
    try {
      const bySuffix = outerTarget('req-plan');
      const plan = await phase.chat(
        { model: 'oh/planexec:plan', messages: [{ role: 'user', content: 'design it' }] },
        bySuffix,
        'oh/planexec',
      );
      assert.equal(plan.choices[0]?.message.content, 'plan answer');
      assert.equal(bySuffix.phase, 'plan');
      assert.equal(bySuffix.providerId, 'plan-provider');

      const byHeader = outerTarget('req-header');
      byHeader.phase = 'plan';
      const header = await phase.chat(
        { model: 'oh/planexec', messages: [{ role: 'user', content: 'design it' }] },
        byHeader,
        'oh/planexec',
      );
      assert.equal(header.choices[0]?.message.content, 'plan answer');

      const byDefault = outerTarget('req-default');
      const exec = await phase.chat(
        { model: 'oh/planexec', messages: [{ role: 'user', content: 'write it' }] },
        byDefault,
        'oh/planexec',
      );
      assert.equal(exec.choices[0]?.message.content, 'exec answer');
      assert.equal(byDefault.phase, 'execute');
      assert.equal(calls.plan, 2);
      assert.equal(calls.execute, 1);
    } finally {
      closeDatabase(db);
    }
  });

  it('pins the phase across a tool loop even if the suffix changes', async () => {
    const { db, calls, phase } = phaseSetup();
    try {
      const target = outerTarget('req-loop', 'conv-plan');
      await phase.chat(
        { model: 'oh/planexec:plan', messages: [{ role: 'user', content: 'design it' }] },
        target,
        'oh/planexec',
      );
      const second = await phase.chat(
        {
          model: 'oh/planexec:execute',
          messages: [
            { role: 'user', content: 'design it' },
            { role: 'assistant', content: '' },
            { role: 'tool', content: 'read result', tool_call_id: 'c1' },
          ],
        },
        target,
        'oh/planexec',
      );
      assert.equal(second.choices[0]?.message.content, 'plan answer');
      assert.equal(target.phase, 'plan');
      assert.equal(target.routerFallback, 'pinned');
      assert.equal(calls.plan, 2);
      assert.equal(calls.execute, 0);
    } finally {
      closeDatabase(db);
    }
  });

  it('falls back to the other phase when the requested one has no target', async () => {
    const { db, router, phaseModel } = phaseSetup();
    try {
      const model: VirtualModel = { ...phaseModel, phases: { plan: [], execute: phaseModel.phases!.execute } };
      const phase = createPhaseRouterAdapter(model, { router, db });
      const target = outerTarget('req-fallback');
      const response = await phase.chat(
        { model: 'oh/planexec:plan', messages: [{ role: 'user', content: 'do it' }] },
        target,
        'oh/planexec',
      );
      assert.equal(response.choices[0]?.message.content, 'exec answer');
      assert.equal(target.phase, 'execute');
      assert.equal(target.routerFallback, 'phase-unavailable');
    } finally {
      closeDatabase(db);
    }
  });

  it('serves the phase suffix through the chat route and records the phase', async () => {
    const { db, router, phaseModel } = phaseSetup();
    try {
      router.set('oh/planexec', {
        providerId: 'phase',
        baseUrl: '',
        upstreamModel: 'oh/planexec',
        adapter: createPhaseRouterAdapter(phaseModel, { router, db }),
      });
      router.alias('oh/planexec:plan', 'oh/planexec');
      router.alias('oh/planexec:execute', 'oh/planexec');
      const key = createApiKey(db, { name: 'owner', role: 'owner' });
      const app = createApp({ logErrors: false }, { db, requireApiKey: true, router });
      const response = await app.request('http://localhost/v1/chat/completions', {
        method: 'POST',
        headers: { authorization: `Bearer ${key.secret}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          model: 'oh/planexec:plan',
          messages: [{ role: 'user', content: 'design it' }],
          stream: false,
        }),
      });
      assert.equal(response.status, 200);
      const body = (await response.json()) as {
        choices: Array<{ message: { content: string } }>;
        provider: string;
        phase: string;
        virtual_model: string;
      };
      assert.equal(body.choices[0]?.message.content, 'plan answer');
      assert.equal(body.provider, 'plan-provider');
      assert.equal(body.phase, 'plan');
      assert.equal(body.virtual_model, 'oh/planexec');
      const row = listUsage(db, { limit: 10 })[0];
      assert.equal(row?.meta?.phase, 'plan');
    } finally {
      closeDatabase(db);
    }
  });
});

describe('oh/auto over the chat route', () => {
  function routed() {
    const { db, router, deps } = setup();
    const auto = createAutoRouterAdapter(model(), deps);
    router.set('oh/auto', {
      providerId: 'auto',
      baseUrl: '',
      upstreamModel: 'oh/auto',
      adapter: auto,
    });
    const key = createApiKey(db, { name: 'owner', role: 'owner' });
    const app = createApp({ logErrors: false }, { db, requireApiKey: true, router });
    return { db, app, key };
  }

  it('answers as the specialist and attributes provider, connection and role', async () => {
    const { db, app, key } = routed();
    try {
      const response = await app.request('http://localhost/v1/chat/completions', {
        method: 'POST',
        headers: { authorization: `Bearer ${key.secret}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          model: 'oh/auto',
          messages: [{ role: 'user', content: 'write a function' }],
          stream: false,
        }),
      });
      assert.equal(response.status, 200);
      const body = (await response.json()) as {
        choices: Array<{ message: { content: string } }>;
        provider: string;
        connection: string;
        role: string;
        virtual_model: string;
      };
      assert.equal(body.choices[0]?.message.content, 'code answer');
      assert.equal(body.provider, 'coder-provider');
      assert.equal(body.connection, 'conn-coder');
      assert.equal(body.role, 'coder');
      assert.equal(body.virtual_model, 'oh/auto');

      const rows = listUsage(db, { limit: 10 });
      assert.equal(rows.length, 2);
      const brainRow = rows.find((row) => row.meta?.slot === 'brain');
      const specialist = rows.find((row) => row.meta?.slot !== 'brain');
      assert.equal(brainRow?.providerId, 'brain-provider');
      assert.equal(specialist?.providerId, 'coder-provider');
      assert.equal(specialist?.meta?.virtualModel, 'oh/auto');
      assert.equal(specialist?.meta?.role, 'coder');
    } finally {
      closeDatabase(db);
    }
  });

  it('streams through oh/auto', async () => {
    const { db, app, key } = routed();
    try {
      const response = await app.request('http://localhost/v1/chat/completions', {
        method: 'POST',
        headers: { authorization: `Bearer ${key.secret}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          model: 'oh/auto',
          messages: [{ role: 'user', content: 'write a function' }],
          stream: true,
        }),
      });
      assert.equal(response.status, 200);
      const text = await response.text();
      assert.match(text, /"content":"code answer"/);
      assert.match(text, /data: \[DONE\]/);
    } finally {
      closeDatabase(db);
    }
  });
});
