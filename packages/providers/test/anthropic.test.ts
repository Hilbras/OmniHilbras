import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fromOpenAIResponse, toOpenAIRequest } from '../src/index.ts';

describe('anthropic messages translator', () => {
  it('maps system, tool use/results, tools and tool_choice', () => {
    const request = toOpenAIRequest({
      model: 'm',
      max_tokens: 100,
      system: [{ type: 'text', text: 'sys' }],
      messages: [
        { role: 'user', content: 'hi' },
        { role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'lookup', input: { q: 'x' } }] },
        {
          role: 'user',
          content: [
            { type: 'tool_result', tool_use_id: 't1', content: 'ok' },
            { type: 'text', text: 'thanks' },
          ],
        },
      ],
      tools: [{ name: 'lookup', description: 'd', input_schema: { type: 'object' } }],
      tool_choice: { type: 'tool', name: 'lookup' },
    });

    assert.equal(request.messages[0]?.role, 'system');
    assert.equal(request.messages[0]?.content, 'sys');
    assert.equal(request.messages[1]?.content, 'hi');
    const assistant = request.messages[2];
    assert.equal(assistant?.role, 'assistant');
    assert.equal(
      (assistant as { tool_calls?: Array<{ function: { name: string } }> }).tool_calls?.[0]?.function.name,
      'lookup',
    );
    const tool = request.messages.find((message) => message.role === 'tool');
    assert.equal(tool?.tool_call_id, 't1');
    assert.equal(tool?.content, 'ok');
    assert.equal(request.tools?.[0]?.function.parameters.type, 'object');
    assert.deepEqual(request.tool_choice, { type: 'function', function: { name: 'lookup' } });
  });

  it('maps PDF document blocks to internal file parts', () => {
    const request = toOpenAIRequest({
      model: 'm',
      max_tokens: 100,
      messages: [
        {
          role: 'user',
          content: [
            {
              type: 'document',
              title: 'report.pdf',
              source: { type: 'base64', media_type: 'application/pdf', data: 'JVBERi0=' },
            },
            { type: 'text', text: 'summarize' },
          ],
        },
      ],
    });
    const content = request.messages[0]?.content;
    assert.ok(Array.isArray(content));
    const file = content[0];
    assert.equal(file?.type, 'file');
    assert.equal((file as { file: { filename: string } }).file.filename, 'report.pdf');
    assert.match((file as { file: { file_data: string } }).file.file_data, /^data:application\/pdf;base64,/);
  });

  it('maps an OpenAI response with text and tool calls', () => {
    const response = fromOpenAIResponse(
      {
        id: 'r1',
        object: 'chat.completion',
        created: 1,
        model: 'm',
        choices: [
          {
            index: 0,
            message: {
              role: 'assistant',
              content: 'hello',
              tool_calls: [{ id: 't1', type: 'function', function: { name: 'lookup', arguments: '{"q":"x"}' } }],
            },
            finish_reason: 'tool_calls',
          },
        ],
        usage: { prompt_tokens: 1, completion_tokens: 2, total_tokens: 3 },
      },
      'm',
    );
    assert.equal(response.type, 'message');
    assert.equal(response.content[0]?.type, 'text');
    assert.equal(response.content[1]?.type, 'tool_use');
    assert.equal(response.stop_reason, 'tool_use');
    assert.equal(response.usage.input_tokens, 1);
    assert.equal(response.usage.output_tokens, 2);
  });
});
