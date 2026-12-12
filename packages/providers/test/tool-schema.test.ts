import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sanitizeChatTools, sanitizeToolSchema } from '../src/tool-schema.ts';

/** The escaped form, as it arrives from an MCP server's JSON. */
const ESCAPED = '^[^\\uD800-\\uDFFF]*$';
/** The decoded form, as `JSON.parse` produces it. */
const DECODED = `^[^${String.fromCharCode(0xd800)}-${String.fromCharCode(0xdfff)}]*$`;

test('removes a surrogate-range pattern and keeps the rest of the schema', () => {
  for (const pattern of [ESCAPED, DECODED]) {
    const schema = {
      type: 'object',
      properties: {
        text: { type: 'string', pattern, description: 'must be valid Unicode' },
        count: { type: 'integer' },
      },
      required: ['text', 'count'],
    };
    const cleaned = sanitizeToolSchema(schema);
    const properties = cleaned.properties as Record<string, Record<string, unknown>>;
    const text = properties.text;
    assert.ok(text);
    assert.equal('pattern' in text, false);
    assert.equal(text.type, 'string');
    assert.equal(text.description, 'must be valid Unicode');
    assert.deepEqual(cleaned.required, ['text', 'count']);
    // The input object is untouched.
    assert.equal(schema.properties.text.pattern, pattern);
  }
});

test('leaves a compileable pattern byte-identical and handles nested schemas', () => {
  const schema = {
    type: 'object',
    properties: {
      name: { type: 'string', pattern: '^[a-z]{1,20}$' },
      nested: { type: 'array', items: { type: 'object', properties: { id: { type: 'string' } } } },
    },
  };
  const cleaned = sanitizeToolSchema(schema);
  assert.deepEqual(cleaned, schema);
});

test('sanitizes function tool parameters without dropping the tool', () => {
  const tools = [
    {
      type: 'function' as const,
      function: {
        name: 'mcp__rea__binary_session',
        parameters: {
          type: 'object',
          properties: { op: { type: 'string', pattern: ESCAPED } },
        },
      },
    },
    { type: 'function' as const, function: { name: 'plain', parameters: { type: 'object' } } },
  ];
  const cleaned = sanitizeChatTools(tools);
  assert.equal(cleaned.length, 2);
  const first = cleaned[0];
  assert.ok(first);
  assert.equal(first.function.name, 'mcp__rea__binary_session');
  const properties = (first.function.parameters as { properties: Record<string, Record<string, unknown>> }).properties;
  const op = properties.op;
  assert.ok(op);
  assert.equal('pattern' in op, false);
  const original = tools[0];
  assert.ok(original);
  const originalParameters = original.function.parameters as {
    properties: Record<string, { pattern?: string }>;
  };
  const originalOp = originalParameters.properties.op;
  assert.ok(originalOp);
  assert.equal(originalOp.pattern, ESCAPED);
});
