import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { after, before, describe, it } from 'node:test';
import type { ChatCompletionRequest } from '@omnihilbras/contract';
import { createGeminiAdapter, fromGeminiResponse, toGeminiRequest } from '../src/index.ts';

let server: ReturnType<typeof createServer>;
let port = 0;
let seenBody: Record<string, unknown> = {};
let seenUrl = '';
let seenKey: string | string[] | undefined;

before(async () => {
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      seenBody = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      seenUrl = req.url ?? '';
      seenKey = req.headers['x-goog-api-key'];
      if (seenUrl.includes(':streamGenerateContent')) {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.write(
          'data: {"candidates":[{"content":{"role":"model","parts":[{"text":"hi"}]},"finishReason":"STOP"}],"usageMetadata":{"promptTokenCount":2,"candidatesTokenCount":3,"totalTokenCount":5}}\n\n',
        );
        res.end();
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          candidates: [{ content: { role: 'model', parts: [{ text: 'hello' }] }, finishReason: 'STOP' }],
          usageMetadata: { promptTokenCount: 2, candidatesTokenCount: 3, totalTokenCount: 5 },
        }),
      );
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
  return `http://127.0.0.1:${port}/v1beta`;
}

function request(): ChatCompletionRequest {
  return {
    model: 'public-model',
    max_tokens: 64,
    messages: [
      { role: 'system', content: 'sys' },
      { role: 'user', content: 'hi' },
    ],
    tools: [{ type: 'function', function: { name: 'lookup', description: 'd', parameters: { type: 'object' } } }],
    tool_choice: 'required',
  };
}

const adapter = createGeminiAdapter();

describe('native gemini adapter', () => {
  it('sends a generateContent request and converts the response', async () => {
    const response = await adapter.chat(
      request(),
      { providerId: 'gemini', baseUrl: baseUrl(), apiKey: 'g-key' },
      'gemini-x',
    );
    assert.match(seenUrl, /\/models\/gemini-x:generateContent/);
    assert.equal(seenKey, 'g-key');
    assert.equal((seenBody.systemInstruction as { parts: Array<{ text: string }> }).parts[0]?.text, 'sys');
    assert.equal((seenBody.generationConfig as { maxOutputTokens: number }).maxOutputTokens, 64);
    assert.equal(
      (seenBody.tools as Array<{ functionDeclarations: Array<{ name: string }> }>)[0]?.functionDeclarations[0]?.name,
      'lookup',
    );
    assert.deepEqual(
      (seenBody.toolConfig as { functionCallingConfig: { mode: string } }).functionCallingConfig.mode,
      'ANY',
    );
    assert.equal(response.choices[0]?.message.content, 'hello');
    assert.equal(response.usage?.total_tokens, 5);
    assert.equal(response.model, 'public-model');
  });

  it('streams text chunks and final usage', async () => {
    const chunks = [];
    for await (const chunk of adapter.streamChat(
      request(),
      { providerId: 'gemini', baseUrl: baseUrl(), apiKey: 'g-key' },
      'gemini-x',
    )) {
      chunks.push(chunk);
    }
    assert.match(seenUrl, /:streamGenerateContent\?alt=sse/);
    assert.equal(chunks.map((chunk) => chunk.choices[0]?.delta.content ?? '').join(''), 'hi');
    const final = chunks.at(-1);
    assert.equal(final?.choices[0]?.finish_reason, 'stop');
    assert.equal(final?.usage?.total_tokens, 5);
  });

  it('translates function calls and tool config', () => {
    const wire = toGeminiRequest({
      model: 'm',
      messages: [
        {
          role: 'assistant',
          content: null,
          tool_calls: [{ id: 't1', type: 'function', function: { name: 'lookup', arguments: '{"q":"x"}' } }],
        },
        { role: 'tool', tool_call_id: 't1', content: 'ok' },
      ],
      tools: [{ type: 'function', function: { name: 'lookup', parameters: { type: 'object' } } }],
      tool_choice: { type: 'function', function: { name: 'lookup' } },
    });
    const firstContent = wire.contents[0];
    const secondContent = wire.contents[1];
    assert.ok(firstContent);
    assert.ok(secondContent);
    assert.equal((firstContent.parts[0] as { functionCall: { name: string } }).functionCall.name, 'lookup');
    assert.equal((secondContent.parts[0] as { functionResponse: { name: string } }).functionResponse.name, 'lookup');
    assert.equal(
      (wire.toolConfig as { functionCallingConfig: { allowedFunctionNames: string[] } }).functionCallingConfig
        .allowedFunctionNames[0],
      'lookup',
    );

    const converted = fromGeminiResponse({
      candidates: [
        {
          content: { role: 'model', parts: [{ functionCall: { name: 'lookup', args: { q: 'y' } } }] },
          finishReason: 'STOP',
        },
      ],
      usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1, totalTokenCount: 2 },
    });
    assert.equal(converted.choices[0]?.finish_reason, 'tool_calls');
    assert.equal(converted.choices[0]?.message.tool_calls?.[0]?.function.name, 'lookup');
  });

  it('maps files, audio and video to Gemini media parts', () => {
    const wire = toGeminiRequest({
      model: 'm',
      messages: [
        {
          role: 'user',
          content: [
            { type: 'file', file: { filename: 'a.pdf', file_data: 'data:application/pdf;base64,JVBERi0=' } },
            { type: 'input_audio', input_audio: { data: 'AAAA', format: 'wav' } },
            { type: 'video_url', video_url: { url: 'https://example.test/v.mp4' } },
          ],
        },
      ],
    });
    const parts = wire.contents[0]?.parts ?? [];
    assert.deepEqual(parts[0], { inlineData: { mimeType: 'application/pdf', data: 'JVBERi0=' } });
    assert.deepEqual(parts[1], { inlineData: { mimeType: 'audio/wav', data: 'AAAA' } });
    assert.deepEqual(parts[2], { fileData: { mimeType: 'video/mp4', fileUri: 'https://example.test/v.mp4' } });
  });
});
