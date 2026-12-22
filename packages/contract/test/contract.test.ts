import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  CONCRETE_ROUTE_PATHS,
  chatCompletionChunkSchema,
  chatCompletionRequestSchema,
  ERROR_CODES,
  errorEnvelope,
  errorEnvelopeSchema,
  healthSchema,
  modelListSchema,
  ROUTE_PREFIXES,
  responsesRequestSchema,
  statusForError,
  usageRecordSchema,
} from '../src/index.ts';

describe('errors', () => {
  it('has unique codes including MISDIRECTED_REQUEST', () => {
    assert.equal(ERROR_CODES.length, 19);
    assert.equal(new Set(ERROR_CODES).size, 19);
  });

  it('builds a valid envelope and maps statuses', () => {
    const envelope = errorEnvelope('BUDGET_EXCEEDED', 'Budget exhausted.', { retryable: true });
    assert.equal(errorEnvelopeSchema.parse(envelope).error.code, 'BUDGET_EXCEEDED');
    assert.equal(statusForError('BUDGET_EXCEEDED'), 402);
    assert.equal(statusForError('NOT_FOUND'), 404);
  });

  it('rejects retryable=false because the wire only carries true', () => {
    assert.throws(() =>
      errorEnvelopeSchema.parse({ error: { code: 'INTERNAL_ERROR', message: 'x', retryable: false } }),
    );
  });
});

describe('chat contract', () => {
  it('parses a minimal request', () => {
    const parsed = chatCompletionRequestSchema.parse({
      model: 'oh/test',
      messages: [{ role: 'user', content: 'hello' }],
      stream: true,
    });
    assert.equal(parsed.messages.length, 1);
  });

  it('rejects an empty message list', () => {
    assert.throws(() => chatCompletionRequestSchema.parse({ model: 'm', messages: [] }));
  });

  it('parses a streaming chunk', () => {
    const chunk = chatCompletionChunkSchema.parse({
      id: 'c1',
      object: 'chat.completion.chunk',
      created: 1,
      model: 'm',
      choices: [{ index: 0, delta: { content: 'hi' }, finish_reason: null }],
    });
    assert.equal(chunk.choices[0]?.delta.content, 'hi');
  });
});

describe('responses contract', () => {
  it('accepts message, function_call and function_call_output input items', () => {
    const parsed = responsesRequestSchema.parse({
      model: 'm',
      input: [
        { role: 'user', content: 'what is the weather?' },
        { type: 'function_call', call_id: 'call_1', name: 'weather', arguments: '{"city":"Cairo"}' },
        { type: 'function_call_output', call_id: 'call_1', output: '{"temp":22}' },
        { role: 'user', content: 'thanks' },
      ],
      tools: [{ type: 'function', name: 'weather', parameters: { type: 'object' } }],
    });
    assert.ok(Array.isArray(parsed.input));
    const items = Array.isArray(parsed.input) ? parsed.input : [];
    assert.equal(items.length, 4);
    const call = items[1];
    assert.equal(call?.type, 'function_call');
    if (call?.type === 'function_call') assert.equal(call.name, 'weather');
    const result = items[2];
    assert.equal(result?.type, 'function_call_output');
    if (result?.type === 'function_call_output') assert.equal(result.call_id, 'call_1');
  });

  it('accepts a structured function_call_output value', () => {
    const parsed = responsesRequestSchema.parse({
      model: 'm',
      input: [{ type: 'function_call_output', call_id: 'c1', output: { ok: true, rows: [1, 2] } }],
    });
    assert.ok(Array.isArray(parsed.input));
    assert.equal(parsed.input.length, 1);
  });

  it('still rejects an unknown item type', () => {
    assert.throws(() => responsesRequestSchema.parse({ model: 'm', input: [{ type: 'not_an_item', call_id: 'c1' }] }));
  });
});

describe('models, usage, health', () => {
  it('parses a model list', () => {
    const list = modelListSchema.parse({ object: 'list', data: [{ id: 'm', object: 'model', owned_by: 'oh' }] });
    assert.equal(list.data[0]?.id, 'm');
  });

  it('parses a usage record', () => {
    const record = usageRecordSchema.parse({
      requestId: 'r1',
      at: new Date().toISOString(),
      endpoint: '/v1/chat/completions',
      status: 200,
      promptTokens: 1,
      completionTokens: 2,
      totalTokens: 3,
    });
    assert.equal(record.totalTokens, 3);
  });

  it('parses health', () => {
    const health = healthSchema.parse({
      service: 'omnihilbras-gateway',
      build: { version: '5.1.0' },
      status: 'ok',
      uptimeMs: 1,
    });
    assert.equal(health.status, 'ok');
  });
});

describe('route surface', () => {
  it('contains the v4 inventory with no duplicates', () => {
    assert.ok(CONCRETE_ROUTE_PATHS.length >= 100, `concrete paths: ${CONCRETE_ROUTE_PATHS.length}`);
    assert.ok(ROUTE_PREFIXES.length >= 40, `prefixes: ${ROUTE_PREFIXES.length}`);
    const all = [...CONCRETE_ROUTE_PATHS, ...ROUTE_PREFIXES];
    assert.equal(new Set(all).size, all.length);
    for (const path of all) assert.ok(path.startsWith('/'), path);
    for (const prefix of ROUTE_PREFIXES) assert.ok(prefix.endsWith('/'), prefix);
  });
});
