import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createConnection, recordUsage } from '@omnihilbras/core';
import type { ChatTarget } from '@omnihilbras/providers';
import { closeDatabase, migrate, openDatabase } from '@omnihilbras/state';
import { repriceUsageCosts } from '../src/cost-backfill.ts';
import { usageCostFor } from '../src/model-cost.ts';

function database() {
  const db = openDatabase(':memory:');
  migrate(db);
  return db;
}

function target(meta: Record<string, Record<string, unknown>>, upstreamModel = 'vendor/model'): ChatTarget {
  return {
    providerId: 'test',
    baseUrl: 'http://127.0.0.1:1',
    upstreamModel,
    model: upstreamModel,
    modelMeta: meta,
    adapter: {} as ChatTarget['adapter'],
  };
}

const usage = { prompt_tokens: 1_000_000, completion_tokens: 1_000_000, total_tokens: 2_000_000 };

describe('request pricing', () => {
  it('uses the provider catalog quote before the list table', () => {
    const priced = usageCostFor(
      target({
        'vendor/model': { pricing: { prompt: '0.000003', completion: '0.000006' } },
      }),
      'test/vendor/model',
      usage,
    );
    assert.equal(priced.source, 'catalog');
    assert.equal(priced.cost.costMicroUsd, 9_000_000); // $3 input + $6 output
  });

  it('finds the catalog row when the upstream id differs from the declared one', () => {
    const priced = usageCostFor(
      {
        providerId: 'test',
        baseUrl: 'http://127.0.0.1:1',
        model: 'test/declared-model',
        upstreamModel: 'vendor/upstream-model',
        modelMeta: { 'declared-model': { pricing: { prompt: '0.000001', completion: '0.000001' } } },
      },
      'test/declared-model',
      usage,
    );
    assert.equal(priced.source, 'catalog');
    assert.equal(priced.cost.costMicroUsd, 2_000_000);
  });

  it('prices a free model at its paid sibling from the same provider', () => {
    const priced = usageCostFor(
      target(
        {
          'vendor/model': { pricing: { prompt: '0.000003', completion: '0.000006' } },
          'vendor/model-free': { pricing: { prompt: '0', completion: '0' } },
        },
        'vendor/model-free',
      ),
      'test/vendor/model-free',
      usage,
    );
    assert.equal(priced.source, 'catalog');
    assert.equal(priced.cost.costMicroUsd, 9_000_000);

    // With no catalog at all, the family list rate is still the paid-equivalent value.
    const listPriced = usageCostFor(target({}), 'deepseek-v4.1-flash-1017-free', usage);
    assert.equal(listPriced.source, 'list-price');
    assert.equal(listPriced.cost.costMicroUsd, 420_000); // $0.14 input + $0.28 output
  });

  it('labels a models.dev fill and a list-price fallback', () => {
    const publicRate = usageCostFor(
      target({
        'vendor/model': { pricing: { prompt: '0.000001', completion: '0.000002' }, pricingSource: 'models.dev' },
      }),
      'test/vendor/model',
      usage,
    );
    assert.equal(publicRate.source, 'models.dev');
    assert.equal(publicRate.cost.costMicroUsd, 3_000_000);

    const list = usageCostFor(target({}), 'claude-haiku-4.5', usage);
    assert.equal(list.source, 'list-price');
    assert.equal(list.cost.priced, true);
  });

  it('leaves an unknown model without a price', () => {
    const priced = usageCostFor(target({}), 'unknown-model-xyz', usage);
    assert.equal(priced.cost.priced, false);
    assert.equal(priced.source, undefined);
  });
});

describe('usage repricing', () => {
  it('reprices a row from its connection catalog and records the source', () => {
    const db = database();
    try {
      createConnection(
        db,
        { providerId: 'groq', authType: 'api-key' },
        {
          modelMeta: {
            'openai/gpt-oss-120b': { pricing: { prompt: '0.00000015', completion: '0.00000075' } },
          },
        },
        'conn_price',
      );
      recordUsage(db, {
        requestId: 'price-1',
        at: new Date().toISOString(),
        providerId: 'groq',
        model: 'groq/openai/gpt-oss-120b',
        connectionId: 'conn_price',
        endpoint: '/v1/chat/completions',
        status: 200,
        promptTokens: 1_000_000,
        completionTokens: 1_000_000,
        totalTokens: 2_000_000,
      });

      const result = repriceUsageCosts(db);
      assert.equal(result.priced, 1);
      const row = db.prepare('SELECT cost_micro_usd, cost_source FROM usage WHERE request_id = ?').get('price-1') as {
        cost_micro_usd: number;
        cost_source: string;
      };
      assert.equal(row.cost_micro_usd, 900_000); // $0.15 + $0.75
      assert.equal(row.cost_source, 'catalog');
    } finally {
      closeDatabase(db);
    }
  });

  it('matches a recorded upstream id even when the requested id is an alias', () => {
    const db = database();
    try {
      createConnection(
        db,
        { providerId: 'reseller', authType: 'api-key' },
        {
          modelMeta: {
            'vendor/real-model': { pricing: { prompt: '0.000001', completion: '0.000001' } },
          },
        },
        'conn_alias',
      );
      recordUsage(db, {
        requestId: 'price-2',
        at: new Date().toISOString(),
        providerId: 'reseller',
        model: 'reseller/friendly-name',
        upstreamModel: 'vendor/real-model',
        connectionId: 'conn_alias',
        endpoint: '/v1/chat/completions',
        status: 200,
        promptTokens: 1_000,
        completionTokens: 1_000,
        totalTokens: 2_000,
      });

      repriceUsageCosts(db);
      const row = db.prepare('SELECT cost_micro_usd, cost_source FROM usage WHERE request_id = ?').get('price-2') as {
        cost_micro_usd: number;
        cost_source: string;
      };
      assert.equal(row.cost_micro_usd, 2_000); // 1k input + 1k output at $1/1M
      assert.equal(row.cost_source, 'catalog');
    } finally {
      closeDatabase(db);
    }
  });

  it('keeps an unknown model unpriced rather than inventing zero', () => {
    const db = database();
    try {
      recordUsage(db, {
        requestId: 'price-3',
        at: new Date().toISOString(),
        providerId: 'test',
        model: 'unknown-model-xyz',
        endpoint: '/v1/chat/completions',
        status: 200,
        promptTokens: 10,
        completionTokens: 5,
        totalTokens: 15,
      });
      repriceUsageCosts(db);
      const row = db.prepare('SELECT cost_micro_usd, cost_source FROM usage WHERE request_id = ?').get('price-3') as {
        cost_micro_usd: number | null;
        cost_source: string | null;
      };
      assert.equal(row.cost_micro_usd, null);
      assert.equal(row.cost_source, null);
    } finally {
      closeDatabase(db);
    }
  });
});
