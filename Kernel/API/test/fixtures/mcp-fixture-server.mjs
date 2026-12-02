#!/usr/bin/env node
/**
 * A scripted MCP server over stdio, used by the gateway's outbound-client tests.
 *
 * It is a real JSON-RPC peer: `initialize`, `notifications/initialized`, `tools/list` with one page, and
 * `tools/call`. The tools deliberately include a name that is not provider-safe (`get-user`), a tool whose name
 * sanitises to the same string as another (`get_user`), one that returns an error result, and one that never answers
 * so a timeout can be measured. No vendor, network or credential is involved.
 */

import { createInterface } from 'node:readline';

const TOOLS = [
  {
    name: 'echo',
    description: 'Echo the text back.',
    inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'], additionalProperties: false },
  },
  {
    name: 'add',
    description: 'Add two numbers.',
    inputSchema: { type: 'object', properties: { a: { type: 'number' }, b: { type: 'number' } }, required: ['a', 'b'], additionalProperties: false },
  },
  {
    name: 'get-user',
    description: 'A name that is not a provider-safe identifier.',
    inputSchema: { type: 'object', properties: { id: { type: 'string' } } },
  },
  {
    name: 'get_user',
    description: 'Sanitises to the same characters as get-user.',
    inputSchema: { type: 'object', properties: { id: { type: 'string' } } },
  },
  {
    name: 'fail',
    description: 'Return an error result.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'hang',
    description: 'Never answer, so the client timeout can be observed.',
    inputSchema: { type: 'object', properties: {} },
  },
];

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

function handle(message) {
  if (!message || typeof message !== 'object') return;
  const { id, method, params } = message;
  if (method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: 'fixture', version: '1.0.0' },
      },
    });
    return;
  }
  if (method === 'notifications/initialized') return;
  if (method === 'tools/list') {
    send({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
    return;
  }
  if (method === 'tools/call') {
    const name = params?.name;
    const args = params?.arguments ?? {};
    if (name === 'hang') return;
    if (name === 'fail') {
      send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: 'the fixture refused' }], isError: true } });
      return;
    }
    if (name === 'echo') {
      send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: String(args.text ?? '') }] } });
      return;
    }
    if (name === 'add') {
      const sum = Number(args.a ?? 0) + Number(args.b ?? 0);
      send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: String(sum) }] } });
      return;
    }
    if (name === 'get-user' || name === 'get_user') {
      send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: `${name}:${String(args.id ?? '')}` }] } });
      return;
    }
    send({ jsonrpc: '2.0', id, error: { code: -32601, message: `Unknown tool: ${String(name)}` } });
    return;
  }
  if (id !== undefined) send({ jsonrpc: '2.0', id, error: { code: -32601, message: `Unknown method: ${String(method)}` } });
}

const lines = createInterface({ input: process.stdin });
lines.on('line', (line) => {
  const text = line.trim();
  if (!text) return;
  let message;
  try {
    message = JSON.parse(text);
  } catch {
    return;
  }
  handle(message);
});
