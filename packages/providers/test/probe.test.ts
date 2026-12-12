import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { after, before, describe, it } from 'node:test';
import { assertProbeUrl, probeProvider, withListPrices } from '../src/probe.ts';

let server: ReturnType<typeof createServer>;
let baseUrl = '';
let lastAuth = '';
let lastUrl = '';
let mode: 'ok' | 'unauthorized' | 'huggingface' | 'large' = 'ok';

before(async () => {
  server = createServer((request, response) => {
    lastAuth = String(request.headers.authorization ?? '');
    lastUrl = String(request.url ?? '');
    if (request.url === '/v1/chat/completions' && request.method === 'POST') {
      let body = '';
      request.on('data', (chunk) => {
        body += String(chunk);
      });
      request.on('end', () => {
        const parsed = JSON.parse(body) as { model?: string; max_tokens?: number };
        if (request.headers.authorization === 'Bearer nvapi-good' && parsed.max_tokens === 1) {
          response.writeHead(200, { 'content-type': 'application/json' });
          response.end(JSON.stringify({ id: 'cmpl', choices: [{ message: { content: 'p' } }] }));
          return;
        }
        response.writeHead(401, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ error: 'bad key' }));
      });
      return;
    }
    if (mode === 'unauthorized') {
      response.writeHead(401, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ error: 'bad key' }));
      return;
    }
    if (mode === 'large') {
      // AnyRouter publishes a 3.4 MB catalog; the old 1 MB cap cut it mid-JSON and reported no
      // models while the provider was answering 200.
      const data = Array.from({ length: 6000 }, (_, index) => ({
        id: `model-${index}`,
        description: 'x'.repeat(200),
      }));
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ object: 'list', data }));
      return;
    }
    if (mode === 'huggingface') {
      // The shape router.huggingface.co/v1/models published on 2026-12-11.
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(
        JSON.stringify({
          object: 'list',
          data: [
            {
              id: 'Qwen/Qwen4-35B-A3B',
              architecture: { input_modalities: ['text', 'image'], output_modalities: ['text'] },
              reasoning: { mandatory: false, default_enabled: true, supported_efforts: ['high', 'low'] },
              providers: [
                {
                  provider: 'featherless-ai',
                  status: 'live',
                  context_length: 1048576,
                  max_completion_tokens: 32768,
                  supports_tools: true,
                  supported_parameters: ['tools', 'temperature'],
                  pricing: { input: 0.06, output: 0.36, input_cache_read: 0.003 },
                },
              ],
            },
          ],
        }),
      );
      return;
    }
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(
      JSON.stringify({
        object: 'list',
        data: [{ id: 'meta/llama-3.3-70b-instruct' }, { id: 'nvidia/llama-3.1-nemotron-70b-instruct' }],
      }),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('no port');
  baseUrl = `http://127.0.0.1:${address.port}/v1`;
});

after(() => {
  server.close();
});

describe('credential probe', () => {
  it('lists models with the bearer key', async () => {
    mode = 'ok';
    const result = await probeProvider({ providerId: 'nvidia', baseUrl, apiKey: 'nvapi-test' });
    assert.equal(result.ok, true);
    assert.equal(result.status, 200);
    assert.deepEqual(result.models, ['meta/llama-3.3-70b-instruct', 'nvidia/llama-3.1-nemotron-70b-instruct']);
    assert.equal(lastAuth, 'Bearer nvapi-test');
  });

  it('reports a refusal verbatim without throwing', async () => {
    mode = 'unauthorized';
    const result = await probeProvider({ providerId: 'nvidia', baseUrl, apiKey: 'wrong' });
    assert.equal(result.ok, false);
    assert.equal(result.status, 401);
    assert.match(result.error ?? '', /bad key/);
    assert.deepEqual(result.models, []);
  });

  it('checks a key with a one-token completion when the model list is public', async () => {
    mode = 'ok';
    const result = await probeProvider(
      { providerId: 'nvidia', baseUrl, apiKey: 'nvapi-good' },
      { mode: 'completion', model: 'meta/llama-3.3-70b-instruct' },
    );
    assert.equal(result.ok, true);
    assert.equal(result.mode, 'completion');
    // The list is read best-effort even for a completion check; NVIDIA publishes it without auth.
    assert.deepEqual(result.models, ['meta/llama-3.3-70b-instruct', 'nvidia/llama-3.1-nemotron-70b-instruct']);

    const refused = await probeProvider(
      { providerId: 'nvidia', baseUrl, apiKey: 'wrong' },
      { mode: 'completion', model: 'meta/llama-3.3-70b-instruct' },
    );
    assert.equal(refused.ok, false);
    assert.equal(refused.status, 401);
    // The public catalog is still returned beside a refused key: the models are a provider fact.
    assert.ok(refused.models.length > 0);
  });

  it('parses a catalog larger than 1 MB instead of reporting no models', async () => {
    mode = 'large';
    const result = await probeProvider({ providerId: 'anyrouter', baseUrl, apiKey: 'sk-ar-v1-test' });
    assert.equal(result.ok, true);
    assert.equal(result.models.length, 6000);
    assert.equal(result.models[5999], 'model-5999');
    mode = 'ok';
  });

  it('reads a catalog from an explicit modelsUrl', async () => {
    mode = 'ok';
    const result = await probeProvider(
      { providerId: 'kilocode', baseUrl, apiKey: 'kilo-token' },
      { mode: 'models', modelsUrl: `${baseUrl}/api/gateway/models` },
    );
    assert.equal(result.ok, true);
    assert.equal(lastUrl.endsWith('/api/gateway/models'), true);
    assert.equal(lastAuth, 'Bearer kilo-token');
    assert.deepEqual(result.models, ['meta/llama-3.3-70b-instruct', 'nvidia/llama-3.1-nemotron-70b-instruct']);
  });

  it('reads the live provider row of a Hugging Face catalog', async () => {
    mode = 'huggingface';
    const result = await probeProvider({ providerId: 'huggingface', baseUrl, apiKey: 'hf-test' }, { mode: 'models' });
    assert.equal(result.ok, true);
    assert.deepEqual(result.models, ['Qwen/Qwen4-35B-A3B']);
    const meta = result.modelMeta?.['Qwen/Qwen4-35B-A3B'];
    assert.ok(meta);
    assert.equal(meta.contextLength, 1048576);
    assert.equal(meta.maxCompletionTokens, 32768);
    assert.deepEqual(meta.inputModalities, ['text', 'image']);
    assert.ok((meta.supportedParameters as string[]).includes('tools'));
    const pricing = meta.pricing as { prompt?: string; completion?: string };
    assert.ok(Math.abs(Number(pricing.prompt) - 0.00000006) < 1e-12);
    assert.ok(Math.abs(Number(pricing.completion) - 0.00000036) < 1e-12);
    mode = 'ok';
  });

  it('fills a list price only where the catalog stated none, and labels it', () => {
    const filled = withListPrices(['gpt-4o-mini', 'private-model-xyz'], undefined);
    assert.ok(filled);
    const entry = filled['gpt-4o-mini'];
    assert.equal(entry?.pricingSource, 'list-price');
    const pricing = entry.pricing as { prompt?: string; completion?: string };
    assert.ok(Math.abs(Number(pricing.prompt) - 0.00000015) < 1e-12);
    assert.equal('private-model-xyz' in filled, false);

    const stated = withListPrices(['gpt-4o-mini'], {
      'gpt-4o-mini': { pricing: { prompt: '0.000002', completion: '0.000004' } },
    });
    assert.deepEqual(stated?.['gpt-4o-mini']?.pricing, { prompt: '0.000002', completion: '0.000004' });
    assert.equal(stated?.['gpt-4o-mini']?.pricingSource, undefined);
  });

  it('accepts a credential without a request when the sign-in proved it', async () => {
    lastUrl = '';
    const result = await probeProvider(
      { providerId: 'kiro', baseUrl: 'https://q.us-east-1.amazonaws.com' },
      { mode: 'credential', staticModels: ['claude-sonnet-5', 'gpt-5.6-sol'] },
    );
    assert.equal(result.ok, true);
    assert.equal(result.mode, 'credential');
    assert.equal(result.latencyMs, 0);
    assert.deepEqual(result.models, ['claude-sonnet-5', 'gpt-5.6-sol']);
    assert.equal(lastUrl, '');
  });

  it('refuses non-https endpoints outside loopback', () => {
    assert.throws(() => assertProbeUrl('http://example.com/v1/models'), /https/);
    assert.throws(() => assertProbeUrl('ftp://example.com/models'), /https/);
    assert.doesNotThrow(() => assertProbeUrl('https://integrate.api.nvidia.com/v1/models'));
    assert.doesNotThrow(() => assertProbeUrl('http://127.0.0.1:8000/v1/models'));
  });
});
