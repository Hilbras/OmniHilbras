import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import type { ChatCompletionRequest, ChatCompletionResponse } from '@omnihilbras/contract';
import { createApiKey, listUsage } from '@omnihilbras/core';
import {
  MapModelRouter,
  type ProviderAdapter,
  ProviderRequestError,
  type ProviderTarget,
} from '@omnihilbras/providers';
import { closeDatabase, migrate, openDatabase } from '@omnihilbras/state';
import { createApp } from '../src/app.ts';
import { detectRequiredCapabilities, reorderByCapabilities } from '../src/combo-order.ts';
import {
  createSmartRouterAdapter,
  parseSmartDecision,
  registerSmartRoutes,
  resetSmartSticky,
  type SmartRouterDeps,
  smartStickySize,
  smartThreshold,
} from '../src/smart-router.ts';
import { normalizeSmartConfig, normalizeSmartPolicy, type VirtualModel } from '../src/virtual-models.ts';

function completion(content: string): ChatCompletionResponse {
  return {
    id: 'cmpl',
    object: 'chat.completion',
    created: 1,
    model: 'm',
    choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 },
  };
}

function adapter(
  id: string,
  handler: (request: ChatCompletionRequest, target: { providerId: string }) => Promise<ChatCompletionResponse>,
): ProviderAdapter {
  return {
    id,
    chat: handler,
    async *streamChat(request, target, upstreamModel) {
      const response = await handler(request, target as { providerId: string });
      yield {
        id: 'chunk',
        object: 'chat.completion.chunk',
        created: 1,
        model: upstreamModel,
        choices: [{ index: 0, delta: { content: response.choices[0]?.message.content ?? '' }, finish_reason: 'stop' }],
        usage: response.usage,
      };
    },
  };
}

function outerTarget(requestId: string, conversationId?: string): ProviderTarget {
  return {
    providerId: 'smart',
    baseUrl: '',
    requestId,
    endpoint: '/v1/chat/completions',
    ...(conversationId ? { conversationId } : {}),
  };
}

function smartModel(overrides: Partial<VirtualModel> = {}): VirtualModel {
  return {
    id: 'combo/smart',
    name: 'Smart',
    enabled: true,
    strategy: 'smart',
    targets: [
      { connectionId: 'conn-fast', upstreamModelId: 'fast-model', priority: 0, enabled: true },
      { connectionId: 'conn-strong', upstreamModelId: 'strong-model', priority: 1, enabled: true },
    ],
    brain: {
      targets: [{ connectionId: 'conn-brain', upstreamModelId: 'brain-model', priority: 0, enabled: true }],
      maxTokens: 128,
    },
    smartPolicy: 'smart',
    confidenceThreshold: 0.8,
    digestMaxChars: 6000,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

const ask: ChatCompletionRequest = { model: 'combo/smart', messages: [{ role: 'user', content: 'hello' }] };

function setup(now?: () => number) {
  const db = openDatabase(':memory:');
  migrate(db);
  const router = new MapModelRouter();
  const calls = { brain: 0, fast: 0, strong: 0 };
  let brainAnswer: () => Promise<ChatCompletionResponse> = async () =>
    completion('{"choice":"strong-model","confidence":0.95}');
  let strongHandler: () => Promise<ChatCompletionResponse> = async () => completion('strong answer');
  const received: { fast?: ChatCompletionRequest; strong?: ChatCompletionRequest } = {};

  router.set('brain-model', {
    providerId: 'brain-provider',
    baseUrl: '',
    connectionId: 'conn-brain',
    upstreamModel: 'brain-model',
    adapter: adapter('brain', async () => {
      calls.brain += 1;
      return brainAnswer();
    }),
  });
  router.set('fast-model', {
    providerId: 'alpha',
    baseUrl: '',
    connectionId: 'conn-fast',
    upstreamModel: 'fast-model',
    adapter: adapter('fast', async (request) => {
      calls.fast += 1;
      received.fast = request;
      return completion('fast answer');
    }),
  });
  router.set('strong-model', {
    providerId: 'beta',
    baseUrl: '',
    connectionId: 'conn-strong',
    upstreamModel: 'strong-model',
    adapter: adapter('strong', async (request) => {
      calls.strong += 1;
      received.strong = request;
      return strongHandler();
    }),
  });
  const deps: SmartRouterDeps = { router, db, ...(now ? { now } : {}) };
  return {
    db,
    router,
    deps,
    calls,
    received,
    setBrainAnswer: (next: () => Promise<ChatCompletionResponse>) => {
      brainAnswer = next;
    },
    setStrongHandler: (next: () => Promise<ChatCompletionResponse>) => {
      strongHandler = next;
    },
  };
}

describe('smart combo routing engine', () => {
  beforeEach(() => resetSmartSticky());

  it('parses JSON and bare choices and rejects unknown or malformed answers', () => {
    assert.deepEqual(parseSmartDecision('{"choice":"fast-model","confidence":0.9}', ['fast-model']), {
      choice: 'fast-model',
      confidence: 0.9,
    });
    assert.deepEqual(parseSmartDecision('{"choice":"fast-model","confidence":"0.4"}', ['fast-model']), {
      choice: 'fast-model',
      confidence: 0.4,
    });
    assert.deepEqual(parseSmartDecision('fast-model', ['fast-model']), { choice: 'fast-model', confidence: null });
    assert.equal(parseSmartDecision('{"choice":"ghost","confidence":0.99}', ['fast-model']), undefined);
    assert.equal(parseSmartDecision('not json', ['fast-model']), undefined);
  });

  it('normalizes the policy and clamps the threshold', () => {
    assert.equal(normalizeSmartPolicy('smart-switch-70'), 'smart-switch-70');
    assert.equal(normalizeSmartPolicy('smart-switch-250'), 'smart');
    assert.equal(normalizeSmartPolicy('nonsense'), 'smart');
    assert.equal(smartThreshold('smart-switch-70', 0.5), 0.7);
    assert.equal(smartThreshold('smart-switch-90', 0.5), 0.9);
    assert.equal(smartThreshold('smart', 0.65), 0.65);
    assert.equal(smartThreshold('smart', undefined), 0.8);
    const smart = normalizeSmartConfig({ smartPolicy: 'smart-switch-80', confidenceThreshold: 9 }, undefined);
    assert.equal(smart.smartPolicy, 'smart-switch-80');
    assert.equal(smart.confidenceThreshold, 1);
  });

  it('routes to the classifier choice on the first turn and records the brain call', async () => {
    const { db, deps, calls } = setup();
    try {
      const combo = createSmartRouterAdapter(smartModel(), deps);
      const target = outerTarget('req-1');
      const response = await combo.chat(ask, target, 'combo/smart');
      assert.equal(response.choices[0]?.message.content, 'strong answer');
      assert.equal(calls.brain, 1);
      assert.equal(calls.fast, 0);
      assert.equal(calls.strong, 1);
      assert.equal(target.providerId, 'beta');
      assert.equal(target.virtualModel, 'combo/smart');
      const brainRow = listUsage(db, { limit: 10 }).find((row) => row.requestId === 'req-1:brain');
      assert.equal(brainRow?.providerId, 'brain-provider');
      assert.equal(brainRow?.meta?.slot, 'brain');
    } finally {
      closeDatabase(db);
    }
  });

  it('keeps the default order when first-turn confidence is below the threshold', async () => {
    const { db, deps, calls, setBrainAnswer } = setup();
    try {
      setBrainAnswer(async () => completion('{"choice":"strong-model","confidence":0.4}'));
      const combo = createSmartRouterAdapter(smartModel(), deps);
      const target = outerTarget('req-2');
      const response = await combo.chat(ask, target, 'combo/smart');
      assert.equal(response.choices[0]?.message.content, 'fast answer');
      assert.equal(calls.fast, 1);
      assert.equal(target.routerFallback, 'below-threshold');
      assert.equal(smartStickySize(), 0);
    } finally {
      closeDatabase(db);
    }
  });

  it('retains the sticky member below the threshold and switches above it', async () => {
    const { db, deps, calls, setBrainAnswer } = setup();
    try {
      const combo = createSmartRouterAdapter(smartModel(), deps);
      // Turn 1: classifier picks the strong model -> sticky.
      const first = outerTarget('req-3a', 'conv-1');
      await combo.chat(ask, first, 'combo/smart');
      assert.equal(calls.strong, 1);
      assert.equal(calls.brain, 1);

      // Turn 2: classifier prefers the fast model but only at 0.5 -> retain strong.
      setBrainAnswer(async () => completion('{"choice":"fast-model","confidence":0.5}'));
      const second = outerTarget('req-3b', 'conv-1');
      const response = await combo.chat(ask, second, 'combo/smart');
      assert.equal(response.choices[0]?.message.content, 'strong answer');
      assert.equal(calls.strong, 2);
      assert.equal(calls.fast, 0);
      assert.equal(calls.brain, 2);
      assert.equal(second.routerFallback, 'below-threshold');

      // Turn 3: classifier prefers the fast model at 0.85 -> switch.
      setBrainAnswer(async () => completion('{"choice":"fast-model","confidence":0.85}'));
      const third = outerTarget('req-3c', 'conv-1');
      const switched = await combo.chat(ask, third, 'combo/smart');
      assert.equal(switched.choices[0]?.message.content, 'fast answer');
      assert.equal(calls.fast, 1);
      assert.equal(calls.brain, 3);
    } finally {
      closeDatabase(db);
    }
  });

  it('smart-switch-70 switches at 0.70 and retains below it', async () => {
    const { db, deps, calls, setBrainAnswer } = setup();
    try {
      const combo = createSmartRouterAdapter(smartModel({ smartPolicy: 'smart-switch-70' }), deps);
      await combo.chat(ask, outerTarget('req-4a', 'conv-2'), 'combo/smart');
      assert.equal(calls.strong, 1);

      setBrainAnswer(async () => completion('{"choice":"fast-model","confidence":0.65}'));
      await combo.chat(ask, outerTarget('req-4b', 'conv-2'), 'combo/smart');
      assert.equal(calls.strong, 2);
      assert.equal(calls.fast, 0);

      setBrainAnswer(async () => completion('{"choice":"fast-model","confidence":0.72}'));
      await combo.chat(ask, outerTarget('req-4c', 'conv-2'), 'combo/smart');
      assert.equal(calls.fast, 1);
    } finally {
      closeDatabase(db);
    }
  });

  it('strict chooses once and never calls the classifier again for the session', async () => {
    const { db, deps, calls, setBrainAnswer } = setup();
    try {
      const combo = createSmartRouterAdapter(smartModel({ smartPolicy: 'strict' }), deps);
      await combo.chat(ask, outerTarget('req-5a', 'conv-3'), 'combo/smart');
      assert.equal(calls.brain, 1);
      assert.equal(calls.strong, 1);

      setBrainAnswer(async () => completion('{"choice":"fast-model","confidence":0.99}'));
      const second = outerTarget('req-5b', 'conv-3');
      const response = await combo.chat(ask, second, 'combo/smart');
      assert.equal(response.choices[0]?.message.content, 'strong answer');
      assert.equal(calls.brain, 1);
      assert.equal(second.routerFallback, 'pinned');
    } finally {
      closeDatabase(db);
    }
  });

  it('per-turn re-evaluates every turn and never stores a sticky session', async () => {
    const { db, deps, calls, setBrainAnswer } = setup();
    try {
      const combo = createSmartRouterAdapter(smartModel({ smartPolicy: 'per-turn' }), deps);
      await combo.chat(ask, outerTarget('req-6a', 'conv-4'), 'combo/smart');
      assert.equal(calls.strong, 1);
      setBrainAnswer(async () => completion('{"choice":"fast-model","confidence":0.99}'));
      const second = outerTarget('req-6b', 'conv-4');
      const response = await combo.chat(ask, second, 'combo/smart');
      assert.equal(response.choices[0]?.message.content, 'fast answer');
      assert.equal(calls.brain, 2);
      assert.equal(smartStickySize(), 0);
    } finally {
      closeDatabase(db);
    }
  });

  it('falls back to the default order when the classifier names an unknown model', async () => {
    const { db, deps, calls, setBrainAnswer } = setup();
    try {
      setBrainAnswer(async () => completion('{"choice":"ghost-model","confidence":0.99}'));
      const combo = createSmartRouterAdapter(smartModel(), deps);
      const target = outerTarget('req-7');
      const response = await combo.chat(ask, target, 'combo/smart');
      assert.equal(response.choices[0]?.message.content, 'fast answer');
      assert.equal(calls.fast, 1);
      assert.equal(calls.strong, 0);
      assert.equal(target.routerFallback, 'invalid-decision');
      assert.equal(smartStickySize(), 0);
    } finally {
      closeDatabase(db);
    }
  });

  it('expires a sticky session after two hours', async () => {
    let clock = 1_000_000;
    const { db, deps, calls, setBrainAnswer } = setup(() => clock);
    try {
      const combo = createSmartRouterAdapter(smartModel(), deps);
      await combo.chat(ask, outerTarget('req-8a', 'conv-5'), 'combo/smart');
      assert.equal(calls.strong, 1);

      clock += 2 * 60 * 60_000 + 1;
      setBrainAnswer(async () => {
        throw new ProviderRequestError('brain-provider', 503, 'brain down');
      });
      const expired = outerTarget('req-8b', 'conv-5');
      const response = await combo.chat(ask, expired, 'combo/smart');
      // The sticky strong model expired, so a failed classifier falls back to the priority order.
      assert.equal(response.choices[0]?.message.content, 'fast answer');
      assert.equal(calls.fast, 1);
      assert.equal(expired.routerFallback, 'brain-failed');
    } finally {
      closeDatabase(db);
    }
  });

  it('pins the sticky member for a tool continuation without calling the classifier', async () => {
    const { db, deps, calls } = setup();
    try {
      const combo = createSmartRouterAdapter(smartModel(), deps);
      await combo.chat(ask, outerTarget('req-9a', 'conv-6'), 'combo/smart');
      assert.equal(calls.brain, 1);
      const continuation: ChatCompletionRequest = {
        model: 'combo/smart',
        messages: [
          { role: 'user', content: 'run the tests' },
          { role: 'assistant', content: 'calling tool' },
          { role: 'tool', content: 'ok' },
        ],
      };
      const response = await combo.chat(continuation, outerTarget('req-9b', 'conv-6'), 'combo/smart');
      assert.equal(response.choices[0]?.message.content, 'strong answer');
      assert.equal(calls.brain, 1);
      assert.equal(calls.strong, 2);
    } finally {
      closeDatabase(db);
    }
  });

  it('clears the sticky session when the chosen member fails', async () => {
    const { db, deps, calls, setBrainAnswer, setStrongHandler } = setup();
    try {
      const combo = createSmartRouterAdapter(smartModel(), deps);
      await combo.chat(ask, outerTarget('req-10a', 'conv-7'), 'combo/smart');
      assert.equal(calls.strong, 1);

      setStrongHandler(async () => {
        throw new ProviderRequestError('beta', 503, 'strong down');
      });
      const failed = await combo.chat(ask, outerTarget('req-10b', 'conv-7'), 'combo/smart');
      assert.equal(failed.choices[0]?.message.content, 'fast answer');
      assert.equal(smartStickySize(), 0);

      setBrainAnswer(async () => {
        throw new ProviderRequestError('brain-provider', 503, 'brain down');
      });
      const next = outerTarget('req-10c', 'conv-7');
      const response = await combo.chat(ask, next, 'combo/smart');
      assert.equal(response.choices[0]?.message.content, 'fast answer');
      assert.equal(next.routerFallback, 'brain-failed');
    } finally {
      closeDatabase(db);
    }
  });

  it('streams through the chosen member', async () => {
    const { db, deps } = setup();
    try {
      const combo = createSmartRouterAdapter(smartModel(), deps);
      const target = outerTarget('req-11');
      const chunks: string[] = [];
      for await (const chunk of combo.streamChat(ask, target, 'combo/smart')) {
        const text = chunk.choices[0]?.delta?.content;
        if (text) chunks.push(text);
      }
      assert.deepEqual(chunks, ['strong answer']);
      assert.equal(target.virtualModel, 'combo/smart');
    } finally {
      closeDatabase(db);
    }
  });
});

describe('smart combo capability ordering and tool flattening', () => {
  beforeEach(() => resetSmartSticky());

  it('detects hard modalities on the current turn only', () => {
    const request: ChatCompletionRequest = {
      model: 'combo/smart',
      messages: [
        { role: 'user', content: [{ type: 'image_url', image_url: { url: 'https://x/a.png' } }] },
        { role: 'assistant', content: 'seen' },
        { role: 'user', content: 'plain follow-up' },
      ],
    };
    assert.equal(detectRequiredCapabilities(request).size, 0);
    const withImage: ChatCompletionRequest = {
      model: 'combo/smart',
      messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'https://x/a.png' } }] }],
    };
    assert.deepEqual([...detectRequiredCapabilities(withImage)], ['vision']);
    const withPdf: ChatCompletionRequest = {
      model: 'combo/smart',
      messages: [
        {
          role: 'user',
          content: [{ type: 'file', file: { filename: 'doc.pdf', file_data: 'data:application/pdf;base64,AA' } }],
        },
      ],
    };
    assert.deepEqual([...detectRequiredCapabilities(withPdf)], ['pdf']);
  });

  it('reorders by hard then soft capabilities without dropping any target', async () => {
    const { db, router, deps, calls } = setup();
    try {
      router.set('text-model', {
        providerId: 'text',
        baseUrl: '',
        connectionId: 'conn-text',
        upstreamModel: 'text-model',
        modelMeta: { 'text-model': { inputModalities: ['text'] } },
        adapter: adapter('text', async () => completion('text answer')),
      });
      router.set('fast-model', {
        providerId: 'alpha',
        baseUrl: '',
        connectionId: 'conn-fast',
        upstreamModel: 'fast-model',
        modelMeta: { 'fast-model': { inputModalities: ['text', 'image'], supportedParameters: ['temperature'] } },
        adapter: adapter('fast', async () => {
          calls.fast += 1;
          return completion('fast answer');
        }),
      });
      const textTarget = router.resolve('text-model');
      const visionTarget = router.resolve('fast-model');
      assert.ok(textTarget && visionTarget);
      const required = new Set(['vision', 'search'] as const);
      const ordered = reorderByCapabilities([textTarget, visionTarget], required);
      assert.equal(ordered.length, 2);
      assert.equal(ordered[0]?.upstreamModel, 'fast-model');

      const combo = createSmartRouterAdapter(
        smartModel({
          brain: { targets: [], maxTokens: 64 },
          targets: [
            { connectionId: 'conn-text', upstreamModelId: 'text-model', priority: 0, enabled: true },
            { connectionId: 'conn-fast', upstreamModelId: 'fast-model', priority: 1, enabled: true },
          ],
        }),
        deps,
      );
      const request: ChatCompletionRequest = {
        model: 'combo/smart',
        messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'https://x/a.png' } }] }],
      };
      const response = await combo.chat(request, outerTarget('req-cap'), 'combo/smart');
      assert.equal(response.choices[0]?.message.content, 'fast answer');
      assert.equal(calls.fast, 1);
    } finally {
      closeDatabase(db);
    }
  });

  it('flattens the tool transcript for a member whose catalog states no tool support', async () => {
    const { db, router, deps, received } = setup();
    try {
      router.set('strong-model', {
        providerId: 'beta',
        baseUrl: '',
        connectionId: 'conn-strong',
        upstreamModel: 'strong-model',
        modelMeta: { 'strong-model': { supportedParameters: ['temperature'] } },
        adapter: adapter('strong', async (request) => {
          received.strong = request;
          return completion('strong answer');
        }),
      });
      const combo = createSmartRouterAdapter(smartModel(), deps);
      const request: ChatCompletionRequest = {
        model: 'combo/smart',
        messages: [
          { role: 'user', content: 'list files' },
          {
            role: 'assistant',
            content: '',
            tool_calls: [{ id: 'call-1', type: 'function', function: { name: 'ls', arguments: '{}' } }],
          },
          { role: 'tool', tool_call_id: 'call-1', content: 'a.txt' },
        ],
        tools: [{ type: 'function', function: { name: 'ls', parameters: { type: 'object', properties: {} } } }],
      };
      await combo.chat(request, outerTarget('req-flat'), 'combo/smart');
      const seen = received.strong;
      assert.ok(seen);
      assert.equal(seen.tools, undefined);
      assert.doesNotMatch(JSON.stringify(seen.messages), /tool_calls/);
      assert.match(JSON.stringify(seen.messages), /\[Called tools: ls\]/);
      assert.match(JSON.stringify(seen.messages), /\[Tool result: a\.txt\]/);
    } finally {
      closeDatabase(db);
    }
  });
});

describe('smart combo over the chat route', () => {
  beforeEach(() => resetSmartSticky());

  it('registers a smart virtual model and attributes the served member', async () => {
    const { db, router, calls } = setup();
    try {
      registerSmartRoutes(router, db, [smartModel()]);
      const key = createApiKey(db, { name: 'owner', role: 'owner' });
      const app = createApp({ logErrors: false }, { db, requireApiKey: true, router });
      const response = await app.request('http://localhost/v1/chat/completions', {
        method: 'POST',
        headers: { authorization: `Bearer ${key.secret}`, 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'combo/smart', messages: [{ role: 'user', content: 'hello' }], stream: false }),
      });
      assert.equal(response.status, 200);
      const body = (await response.json()) as {
        choices: Array<{ message: { content: string } }>;
        provider: string;
        connection: string;
        virtual_model: string;
      };
      assert.equal(body.choices[0]?.message.content, 'strong answer');
      assert.equal(body.provider, 'beta');
      assert.equal(body.connection, 'conn-strong');
      assert.equal(body.virtual_model, 'combo/smart');
      assert.equal(calls.brain, 1);
      assert.equal(listUsage(db, { limit: 10 }).length, 2);
    } finally {
      closeDatabase(db);
    }
  });
});
