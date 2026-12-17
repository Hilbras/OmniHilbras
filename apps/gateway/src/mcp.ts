import { type ChildProcessWithoutNullStreams, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { isAbsolute } from 'node:path';
import type {
  ChatCompletionChunk,
  ChatCompletionRequest,
  ChatCompletionResponse,
  ToolCall,
} from '@omnihilbras/contract';
import type { CredentialVault } from '@omnihilbras/core';
import type { ProviderAdapter, ProviderTarget } from '@omnihilbras/providers';
import { providerFetch } from '@omnihilbras/providers';
import type { Database } from '@omnihilbras/state';
import { openMcpSecrets } from './mcp-secrets.ts';

/**
 * Outbound MCP tools.
 *
 * A gateway that only exposes MCP *to* clients is not an agent gateway. This runtime connects to the
 * configured servers, names their tools `mcp__<server>__<tool>`, adds them to a provider request, and
 * executes the calls the model returns before asking again for the final answer.
 *
 * The client is deliberately narrow: initialize, tools/list, tools/call. It supports stdio and
 * Streamable HTTP. Process commands are operator state (absolute path, argv array, `shell: false`),
 * never request data; every result is bounded before it reaches a prompt.
 */
const PROTOCOL_VERSION = '2025-06-18';
const CLIENT_NAME = 'omnihilbras-gateway';
const MAX_TOOLS_PER_SERVER = 200;
const MAX_TOOL_PAGES = 10;
const MAX_RESULT_BYTES = 64 * 1024;
const SURFACE_TTL_MS = 60_000;
const FAILURE_COOLDOWN_MS = 30_000;
const MAX_ROUNDS = 4;
const HEADER_NAME = /^[A-Za-z0-9-]{1,64}$/;

interface McpRow {
  id: string;
  name: string;
  transport: string;
  config: string;
  enabled: number;
  created_at: string;
}

interface McpSpec {
  id: string;
  name: string;
  transport: 'stdio' | 'http';
  command?: string;
  args: string[];
  env?: Record<string, string>;
  cwd?: string;
  url?: string;
  headers?: Record<string, string>;
  timeoutMs: number;
  allow?: string[];
  deny?: string[];
}

export interface McpToolDef {
  name: string;
  description?: string;
  parameters: Record<string, unknown>;
  serverId: string;
  toolName: string;
}

interface McpTool {
  name: string;
  description?: string;
  inputSchema: Record<string, unknown>;
}

type JsonRpcResponse = {
  id?: number | string | null;
  result?: unknown;
  error?: { code?: number; message?: string };
};

class McpError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'McpError';
  }
}

function parseConfig(row: McpRow, vault?: CredentialVault): McpSpec {
  let config: Record<string, unknown> = {};
  try {
    config = JSON.parse(row.config) as Record<string, unknown>;
  } catch {
    config = {};
  }
  const stringArray = (value: unknown): string[] =>
    Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
  const stringRecord = (value: unknown): Record<string, string> | undefined => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
    const out: Record<string, string> = {};
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      if (typeof child === 'string') out[key] = child;
    }
    return Object.keys(out).length ? out : undefined;
  };
  // Sealed rows carry no `env`/`headers`; legacy rows still do. Both open into the same spec.
  const sealed = openMcpSecrets(config, vault);
  const env = sealed.env ?? stringRecord(config.env);
  const headers = sealed.headers ?? stringRecord(config.headers);
  return {
    id: row.id,
    name: row.name,
    transport: row.transport === 'http' ? 'http' : 'stdio',
    ...(typeof config.command === 'string' ? { command: config.command } : {}),
    args: stringArray(config.args),
    ...(env ? { env } : {}),
    ...(typeof config.cwd === 'string' ? { cwd: config.cwd } : {}),
    ...(typeof config.url === 'string' ? { url: config.url } : {}),
    ...(headers ? { headers } : {}),
    timeoutMs:
      typeof config.timeoutMs === 'number' && Number.isFinite(config.timeoutMs) && config.timeoutMs > 0
        ? Math.min(Math.floor(config.timeoutMs), 120_000)
        : 20_000,
    ...(config.tools && typeof config.tools === 'object'
      ? (() => {
          const tools = config.tools as { allow?: unknown; deny?: unknown };
          return {
            ...(stringArray(tools.allow).length ? { allow: stringArray(tools.allow) } : {}),
            ...(stringArray(tools.deny).length ? { deny: stringArray(tools.deny) } : {}),
          };
        })()
      : {}),
  };
}

function signature(spec: McpSpec): string {
  return createHash('sha256').update(JSON.stringify(spec)).digest('hex').slice(0, 16);
}

function httpUrl(value: string | undefined): string {
  if (!value) throw new McpError('An HTTP MCP server needs a url.');
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new McpError('The MCP server url is invalid.');
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new McpError('The MCP server url must be http(s).');
  if (url.username || url.password) throw new McpError('The MCP server url must not carry credentials.');
  return url.toString();
}

function safeHeaders(value: Record<string, string> | undefined): Record<string, string> {
  const out: Record<string, string> = {
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
  };
  for (const [name, headerValue] of Object.entries(value ?? {})) {
    if (!HEADER_NAME.test(name)) throw new McpError(`Invalid MCP header name: ${name}`);
    out[name] = headerValue;
  }
  return out;
}

interface Session {
  initialize(): Promise<void>;
  listTools(): Promise<McpTool[]>;
  call(name: string, args: Record<string, unknown>): Promise<{ content: string; isError: boolean }>;
  close(): void;
}

class StdioSession implements Session {
  private readonly spec: McpSpec;
  private child: ChildProcessWithoutNullStreams | undefined;
  private buffer = '';
  private nextId = 1;
  private readonly pending = new Map<
    number,
    { resolve: (value: JsonRpcResponse) => void; reject: (error: Error) => void; timer: NodeJS.Timeout }
  >();
  private closed = false;

  constructor(spec: McpSpec) {
    this.spec = spec;
  }

  async start(): Promise<void> {
    const command = this.spec.command;
    if (!command || !isAbsolute(command)) throw new McpError('A stdio MCP server needs an absolute command path.');
    const child = spawn(command, this.spec.args, {
      shell: false,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, ...(this.spec.env ?? {}) },
      ...(this.spec.cwd ? { cwd: this.spec.cwd } : {}),
    });
    this.child = child;
    child.on('error', (error) => this.fail(new McpError(`MCP process error: ${error.message}`)));
    /**
     * A server that exits during the handshake leaves this pipe closed, and the next JSON-RPC write
     * raises EPIPE as an 'error' event on the socket. Without a listener that event is uncaught and
     * takes down the gateway — one broken MCP command could stop every provider. Fail the session
     * instead; the caller turns it into the row's "last error".
     */
    child.stdin.on('error', (error: NodeJS.ErrnoException) => {
      this.fail(new McpError(`MCP stdin ${error.code ?? 'error'}: the server stopped.`));
    });
    child.stdout.on('data', (chunk: Buffer) => this.ingest(chunk.toString('utf8')));
    child.stdout.on('error', () => this.fail(new McpError('The MCP server stdout closed.')));
    child.stderr.on('data', (chunk: Buffer) => {
      const line = chunk.toString('utf8').trim();
      if (line) console.warn(`[mcp:${this.spec.id}] ${line}`);
    });
    child.stderr.on('error', () => undefined);
    child.on('exit', (code, signal) => {
      if (!this.closed) this.fail(new McpError(`MCP server exited (${signal ?? code ?? 'unknown'}).`));
    });
  }

  private ingest(chunk: string): void {
    this.buffer += chunk;
    let newline = this.buffer.indexOf('\n');
    while (newline >= 0) {
      const line = this.buffer.slice(0, newline).trim();
      this.buffer = this.buffer.slice(newline + 1);
      if (line) {
        try {
          const message = JSON.parse(line) as JsonRpcResponse;
          if (typeof message.id === 'number' && this.pending.has(message.id)) {
            const waiter = this.pending.get(message.id);
            this.pending.delete(message.id);
            if (waiter) {
              clearTimeout(waiter.timer);
              waiter.resolve(message);
            }
          }
        } catch {
          // stdout may carry a server banner; only JSON-RPC messages are protocol.
        }
      }
      newline = this.buffer.indexOf('\n');
    }
  }

  private fail(error: Error): void {
    this.closed = true;
    for (const waiter of this.pending.values()) {
      clearTimeout(waiter.timer);
      waiter.reject(error);
    }
    this.pending.clear();
  }

  private send(message: Record<string, unknown>): void {
    if (this.closed) throw new McpError('The MCP server is not running.');
    const stdin = this.child?.stdin;
    if (!stdin || stdin.destroyed || !stdin.writable) throw new McpError('The MCP server is not running.');
    try {
      stdin.write(`${JSON.stringify(message)}\n`);
    } catch (error) {
      this.fail(new McpError('The MCP server stopped before it could accept a request.'));
      throw error instanceof Error ? error : new McpError(String(error));
    }
  }

  private request(method: string, params: Record<string, unknown>): Promise<JsonRpcResponse> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new McpError(`MCP ${method} timed out after ${this.spec.timeoutMs} ms.`));
      }, this.spec.timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.send({ jsonrpc: '2.0', id, method, params });
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error instanceof Error ? error : new McpError(String(error)));
      }
    });
  }

  private notify(method: string, params: Record<string, unknown> = {}): void {
    this.send({ jsonrpc: '2.0', method, params });
  }

  async initialize(): Promise<void> {
    if (!this.child) await this.start();
    const response = await this.request('initialize', {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: CLIENT_NAME, version: '5' },
    });
    if (response.error) throw new McpError(response.error.message || 'MCP initialize failed.');
    this.notify('notifications/initialized');
  }

  async listTools(): Promise<McpTool[]> {
    const tools: McpTool[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < MAX_TOOL_PAGES; page++) {
      const response = await this.request('tools/list', cursor ? { cursor } : {});
      if (response.error) throw new McpError(response.error.message || 'MCP tools/list failed.');
      const result = (response.result ?? {}) as { tools?: unknown; nextCursor?: unknown };
      if (Array.isArray(result.tools)) {
        for (const raw of result.tools) {
          if (!raw || typeof raw !== 'object') continue;
          const tool = raw as Record<string, unknown>;
          const name = typeof tool.name === 'string' ? tool.name.trim() : '';
          if (!name) continue;
          tools.push({
            name,
            ...(typeof tool.description === 'string' && tool.description ? { description: tool.description } : {}),
            inputSchema:
              tool.inputSchema && typeof tool.inputSchema === 'object' && !Array.isArray(tool.inputSchema)
                ? (tool.inputSchema as Record<string, unknown>)
                : { type: 'object', properties: {} },
          });
          if (tools.length >= MAX_TOOLS_PER_SERVER) return tools;
        }
      }
      cursor = typeof result.nextCursor === 'string' && result.nextCursor ? result.nextCursor : undefined;
      if (!cursor) break;
    }
    return tools;
  }

  async call(name: string, args: Record<string, unknown>): Promise<{ content: string; isError: boolean }> {
    const response = await this.request('tools/call', { name, arguments: args });
    if (response.error) throw new McpError(response.error.message || 'MCP tools/call failed.');
    return flattenResult(response.result);
  }

  close(): void {
    this.closed = true;
    for (const waiter of this.pending.values()) {
      clearTimeout(waiter.timer);
      waiter.reject(new McpError('The MCP session closed.'));
    }
    this.pending.clear();
    this.child?.kill();
    this.child = undefined;
  }
}

class HttpSession implements Session {
  private readonly spec: McpSpec;
  private sessionId: string | undefined;

  constructor(spec: McpSpec) {
    this.spec = spec;
  }

  private async post(
    payload: Record<string, unknown>,
  ): Promise<{ body: JsonRpcResponse | undefined; sessionId?: string }> {
    const headers = safeHeaders(this.spec.headers);
    if (this.sessionId) headers['mcp-session-id'] = this.sessionId;
    // providerFetch refuses metadata targets, caps redirects and strips credentials on an origin
    // change; the MCP URL and its headers are operator configuration, not a trusted destination.
    const response = await providerFetch(httpUrl(this.spec.url), {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(this.spec.timeoutMs),
    });
    const sessionId = response.headers.get('mcp-session-id') ?? undefined;
    if (!response.ok) {
      const text = await response.text().catch(() => '');
      throw new McpError(`MCP HTTP ${response.status}${text ? `: ${text.slice(0, 200)}` : ''}`);
    }
    const contentType = response.headers.get('content-type') ?? '';
    if (contentType.includes('text/event-stream')) {
      const text = await response.text();
      let found: JsonRpcResponse | undefined;
      for (const line of text.split(/\r?\n/)) {
        if (!line.startsWith('data:')) continue;
        try {
          const message = JSON.parse(line.slice(5).trim()) as JsonRpcResponse;
          if (message.id === payload.id || message.result !== undefined || message.error !== undefined) {
            found = message;
            break;
          }
        } catch {
          // ignore malformed event lines
        }
      }
      if (!found) throw new McpError('The MCP server sent no JSON-RPC response.');
      return { body: found, ...(sessionId ? { sessionId } : {}) };
    }
    const body = (await response.json()) as JsonRpcResponse;
    return { body, ...(sessionId ? { sessionId } : {}) };
  }

  async initialize(): Promise<void> {
    const { body, sessionId } = await this.post({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: CLIENT_NAME, version: '5' } },
    });
    if (body?.error) throw new McpError(body.error.message || 'MCP initialize failed.');
    if (sessionId) this.sessionId = sessionId;
    await this.post({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} });
  }

  async listTools(): Promise<McpTool[]> {
    const { body } = await this.post({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
    if (body?.error) throw new McpError(body.error.message || 'MCP tools/list failed.');
    const result = (body?.result ?? {}) as { tools?: unknown };
    if (!Array.isArray(result.tools)) return [];
    return result.tools.slice(0, MAX_TOOLS_PER_SERVER).flatMap((raw) => {
      if (!raw || typeof raw !== 'object') return [];
      const tool = raw as Record<string, unknown>;
      const name = typeof tool.name === 'string' ? tool.name.trim() : '';
      if (!name) return [];
      return [
        {
          name,
          ...(typeof tool.description === 'string' && tool.description ? { description: tool.description } : {}),
          inputSchema:
            tool.inputSchema && typeof tool.inputSchema === 'object' && !Array.isArray(tool.inputSchema)
              ? (tool.inputSchema as Record<string, unknown>)
              : { type: 'object', properties: {} },
        },
      ];
    });
  }

  async call(name: string, args: Record<string, unknown>): Promise<{ content: string; isError: boolean }> {
    const { body } = await this.post({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name, arguments: args },
    });
    if (body?.error) throw new McpError(body.error.message || 'MCP tools/call failed.');
    return flattenResult(body?.result);
  }

  close(): void {
    /* stateless HTTP: nothing to release */
  }
}

function flattenResult(result: unknown): { content: string; isError: boolean } {
  const record = result && typeof result === 'object' ? (result as Record<string, unknown>) : {};
  const isError = record.isError === true;
  const parts: string[] = [];
  if (Array.isArray(record.content)) {
    for (const raw of record.content) {
      if (!raw || typeof raw !== 'object') continue;
      const block = raw as Record<string, unknown>;
      if (block.type === 'text' && typeof block.text === 'string') parts.push(block.text);
      else if (block.type === 'image') {
        const mime = typeof block.mimeType === 'string' ? block.mimeType : 'image';
        parts.push(`[image: ${mime}, not inlined]`);
      } else if (block.type === 'audio') parts.push('[audio, not inlined]');
      else if (block.type === 'resource') {
        const resource =
          block.resource && typeof block.resource === 'object' ? (block.resource as Record<string, unknown>) : {};
        const uri = typeof resource.uri === 'string' ? resource.uri : 'resource';
        if (typeof resource.text === 'string') parts.push(`[resource: ${uri}]\n${resource.text}`);
        else parts.push(`[resource: ${uri}, binary payload not inlined]`);
      } else if (block.type === 'resource_link' && typeof block.uri === 'string')
        parts.push(`[resource link: ${block.uri}]`);
    }
  }
  if (parts.length === 0 && record.structuredContent !== undefined) {
    try {
      parts.push(JSON.stringify(record.structuredContent));
    } catch {
      parts.push(String(record.structuredContent));
    }
  }
  let text = parts.join('\n\n');
  if (Buffer.byteLength(text) > MAX_RESULT_BYTES) {
    text = `${Buffer.from(text)
      .subarray(0, MAX_RESULT_BYTES - 48)
      .toString('utf8')}\n… [truncated by the gateway]`;
  }
  return { content: text || '(the tool returned no content)', isError };
}

interface Entry {
  signature: string;
  session: Session;
  tools: McpTool[];
  at: number;
}

export class McpRuntime {
  private readonly db: Database;
  private readonly vault?: CredentialVault;
  private readonly entries = new Map<string, Entry>();
  private readonly failures = new Map<string, { message: string; at: number }>();
  private byName = new Map<string, McpToolDef>();
  private closed = false;

  constructor(db: Database, vault?: CredentialVault) {
    this.db = db;
    this.vault = vault;
  }

  private rows(): McpSpec[] {
    const rows = this.db
      .prepare('SELECT * FROM mcp_servers WHERE enabled = 1 ORDER BY name ASC')
      .all() as unknown as McpRow[];
    return rows.map((row) => parseConfig(row, this.vault));
  }

  private async session(spec: McpSpec, force = false): Promise<Entry> {
    const sig = signature(spec);
    const existing = this.entries.get(spec.id);
    if (!force && existing && existing.signature === sig && Date.now() - existing.at < SURFACE_TTL_MS) return existing;
    if (!force) {
      const failure = this.failures.get(spec.id);
      if (failure && Date.now() - failure.at < FAILURE_COOLDOWN_MS) throw new McpError(failure.message);
    }
    existing?.session.close();
    const session: Session = spec.transport === 'http' ? new HttpSession(spec) : new StdioSession(spec);
    try {
      await session.initialize();
      const tools = await session.listTools();
      const entry: Entry = { signature: sig, session, tools, at: Date.now() };
      this.entries.set(spec.id, entry);
      this.failures.delete(spec.id);
      return entry;
    } catch (error) {
      session.close();
      const message = error instanceof Error ? error.message : String(error);
      this.failures.set(spec.id, { message, at: Date.now() });
      this.entries.delete(spec.id);
      throw new McpError(message);
    }
  }

  async surface(): Promise<{ tools: McpToolDef[]; errors: Array<{ serverId: string; message: string }> }> {
    if (this.closed) return { tools: [], errors: [] };
    const tools: McpToolDef[] = [];
    const errors: Array<{ serverId: string; message: string }> = [];
    const taken = new Set<string>();
    const byName = new Map<string, McpToolDef>();
    for (const spec of this.rows()) {
      try {
        const entry = await this.session(spec);
        for (const tool of entry.tools) {
          if (spec.deny?.includes(tool.name)) continue;
          if (spec.allow && !spec.allow.includes(tool.name)) continue;
          const qualified = qualify(spec.id, tool.name, taken);
          taken.add(qualified);
          const def: McpToolDef = {
            name: qualified,
            ...(tool.description ? { description: tool.description } : {}),
            parameters: tool.inputSchema,
            serverId: spec.id,
            toolName: tool.name,
          };
          tools.push(def);
          byName.set(qualified, def);
        }
      } catch (error) {
        errors.push({ serverId: spec.id, message: error instanceof Error ? error.message : String(error) });
      }
    }
    this.byName = byName;
    return { tools, errors };
  }

  async augment(request: ChatCompletionRequest): Promise<ChatCompletionRequest> {
    if (request.tool_choice === 'none') return request;
    const { tools } = await this.surface();
    if (tools.length === 0) return request;
    const existing = new Set((request.tools ?? []).map((tool) => tool.function.name));
    const additions = tools
      .filter((tool) => !existing.has(tool.name))
      .map((tool) => ({
        type: 'function' as const,
        function: {
          name: tool.name,
          ...(tool.description ? { description: tool.description } : {}),
          parameters: tool.parameters,
        },
      }));
    return additions.length ? { ...request, tools: [...(request.tools ?? []), ...additions] } : request;
  }

  async execute(name: string, rawArguments: string): Promise<{ content: string; isError: boolean }> {
    if (this.byName.size === 0) await this.surface();
    const tool = this.byName.get(name) ?? [...this.byName.values()].find((candidate) => candidate.toolName === name);
    if (!tool) throw new McpError(`Unknown MCP tool: ${name}`);
    const spec = this.rows().find((candidate) => candidate.id === tool.serverId);
    if (!spec) throw new McpError(`MCP server is no longer enabled: ${tool.serverId}`);
    const entry = await this.session(spec);
    let args: Record<string, unknown> = {};
    try {
      const parsed = JSON.parse(rawArguments || '{}') as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) args = parsed as Record<string, unknown>;
    } catch {
      throw new McpError(`MCP tool arguments are not JSON: ${rawArguments.slice(0, 120)}`);
    }
    return entry.session.call(tool.toolName, args);
  }

  has(name: string): boolean {
    return this.byName.has(name) || name.startsWith('mcp__');
  }

  async test(
    id: string,
  ): Promise<{ ok: boolean; latencyMs: number; tools: Array<{ name: string; description?: string }>; error?: string }> {
    const spec = this.rows().find((candidate) => candidate.id === id);
    if (!spec) return { ok: false, latencyMs: 0, tools: [], error: 'MCP server not found or disabled.' };
    const started = Date.now();
    try {
      const entry = await this.session(spec, true);
      return {
        ok: true,
        latencyMs: Date.now() - started,
        tools: entry.tools.map((tool) => ({
          name: tool.name,
          ...(tool.description ? { description: tool.description } : {}),
        })),
      };
    } catch (error) {
      return {
        ok: false,
        latencyMs: Date.now() - started,
        tools: [],
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  close(): void {
    this.closed = true;
    for (const entry of this.entries.values()) entry.session.close();
    this.entries.clear();
  }
}

function qualify(serverId: string, toolName: string, taken: ReadonlySet<string>): string {
  const budget = 64 - 'mcp__'.length - serverId.length - '__'.length;
  const sanitized = toolName.replace(/[^A-Za-z0-9_-]/g, '_') || 'tool';
  const hash = createHash('sha256').update(`${serverId}\u0000${toolName}`).digest('hex').slice(0, 6);
  let candidate = `mcp__${serverId}__${sanitized}`.slice(0, 64);
  if (taken.has(candidate))
    candidate = `mcp__${serverId}__${sanitized.slice(0, Math.max(1, budget - 7))}_${hash}`.slice(0, 64);
  let counter = 2;
  while (taken.has(candidate)) {
    const suffix = `_${hash.slice(0, 4)}_${counter++}`;
    candidate = `mcp__${serverId}__${sanitized.slice(0, Math.max(1, budget - suffix.length))}${suffix}`.slice(0, 64);
  }
  return candidate;
}

function addUsage(
  a: ChatCompletionResponse['usage'],
  b: ChatCompletionResponse['usage'],
): ChatCompletionResponse['usage'] {
  if (!a) return b;
  if (!b) return a;
  return {
    prompt_tokens: a.prompt_tokens + b.prompt_tokens,
    completion_tokens: a.completion_tokens + b.completion_tokens,
    total_tokens: a.total_tokens + b.total_tokens,
    ...(a.reasoning_tokens || b.reasoning_tokens
      ? { reasoning_tokens: (a.reasoning_tokens ?? 0) + (b.reasoning_tokens ?? 0) }
      : {}),
    ...(a.cached_tokens || b.cached_tokens ? { cached_tokens: (a.cached_tokens ?? 0) + (b.cached_tokens ?? 0) } : {}),
  };
}

function toolResultMessage(call: ToolCall, content: string): { role: 'tool'; tool_call_id: string; content: string } {
  return { role: 'tool', tool_call_id: call.id, content };
}

/** A non-streaming completion with gateway MCP tools executed until the model answers. */
export async function completeWithMcp(
  runtime: McpRuntime,
  adapter: ProviderAdapter,
  request: ChatCompletionRequest,
  target: ProviderTarget,
  upstreamModel: string,
  signal?: AbortSignal,
): Promise<ChatCompletionResponse> {
  let current = await runtime.augment(request);
  let usage: ChatCompletionResponse['usage'];
  let last: ChatCompletionResponse | undefined;
  for (let round = 0; round < MAX_ROUNDS; round++) {
    const response = await adapter.chat(current, target, upstreamModel, signal);
    last = response;
    usage = addUsage(usage, response.usage);
    const message = response.choices[0]?.message;
    const calls = message?.tool_calls ?? [];
    const mcpCalls = calls.filter((call) => runtime.has(call.function.name));
    if (mcpCalls.length === 0) {
      return usage ? { ...response, usage } : response;
    }
    if (mcpCalls.length !== calls.length) {
      // The client owns its own tools; executing only some and dropping the rest would corrupt the
      // turn, so the provider's answer is returned unchanged.
      return usage ? { ...response, usage } : response;
    }
    const results = await Promise.all(
      mcpCalls.map(async (call) => {
        try {
          return toolResultMessage(call, (await runtime.execute(call.function.name, call.function.arguments)).content);
        } catch (error) {
          return toolResultMessage(call, `MCP error: ${error instanceof Error ? error.message : String(error)}`);
        }
      }),
    );
    current = {
      ...current,
      messages: [
        ...current.messages,
        {
          role: 'assistant',
          content: message?.content ?? null,
          ...(calls.length ? { tool_calls: calls } : {}),
        },
        ...results,
      ],
    };
  }
  if (!last) throw new Error('The provider returned no response.');
  return usage ? { ...last, usage } : last;
}

function chunksToCalls(chunks: ChatCompletionChunk[]): ToolCall[] {
  const calls = new Map<number, { id: string; name: string; arguments: string }>();
  for (const chunk of chunks) {
    for (const delta of chunk.choices[0]?.delta.tool_calls ?? []) {
      const index = delta.index ?? calls.size;
      const entry = calls.get(index) ?? { id: '', name: '', arguments: '' };
      if (delta.id) entry.id = delta.id;
      if (delta.function?.name) entry.name = delta.function.name;
      if (delta.function?.arguments) entry.arguments += delta.function.arguments;
      calls.set(index, entry);
    }
  }
  return [...calls.values()]
    .filter((call) => call.name)
    .map((call) => ({
      id: call.id || `call_${Math.random().toString(36).slice(2, 10)}`,
      type: 'function' as const,
      function: { name: call.name, arguments: call.arguments || '{}' },
    }));
}

/** A streaming completion with gateway MCP tools executed before the final answer is released. */
export async function* streamWithMcp(
  runtime: McpRuntime,
  adapter: ProviderAdapter,
  request: ChatCompletionRequest,
  target: ProviderTarget,
  upstreamModel: string,
  signal?: AbortSignal,
): AsyncIterable<ChatCompletionChunk> {
  let current = await runtime.augment(request);
  const { tools } = await runtime.surface();
  if (tools.length === 0) {
    yield* adapter.streamChat(current, target, upstreamModel, signal);
    return;
  }
  let priorPrompt = 0;
  let priorCompletion = 0;
  for (let round = 0; round < MAX_ROUNDS; round++) {
    const chunks: ChatCompletionChunk[] = [];
    let usage: ChatCompletionChunk['usage'];
    for await (const chunk of adapter.streamChat(current, target, upstreamModel, signal)) {
      chunks.push(chunk);
      if (chunk.usage) usage = chunk.usage;
    }
    const calls = chunksToCalls(chunks);
    const mcpCalls = calls.filter((call) => runtime.has(call.function.name));
    if (mcpCalls.length === 0 || mcpCalls.length !== calls.length) {
      if (priorPrompt || priorCompletion) {
        const final = chunks[chunks.length - 1];
        if (final?.usage) {
          chunks[chunks.length - 1] = {
            ...final,
            usage: {
              ...final.usage,
              prompt_tokens: final.usage.prompt_tokens + priorPrompt,
              completion_tokens: final.usage.completion_tokens + priorCompletion,
              total_tokens: final.usage.total_tokens + priorPrompt + priorCompletion,
            },
          };
        }
      }
      for (const chunk of chunks) yield chunk;
      return;
    }
    priorPrompt += usage?.prompt_tokens ?? 0;
    priorCompletion += usage?.completion_tokens ?? 0;
    const results = await Promise.all(
      mcpCalls.map(async (call) => {
        try {
          return toolResultMessage(call, (await runtime.execute(call.function.name, call.function.arguments)).content);
        } catch (error) {
          return toolResultMessage(call, `MCP error: ${error instanceof Error ? error.message : String(error)}`);
        }
      }),
    );
    current = {
      ...current,
      messages: [...current.messages, { role: 'assistant', content: null, tool_calls: calls }, ...results],
    };
  }
  // Out of rounds: release the last round rather than a silent empty stream.
  const final = await adapter.chat(current, target, upstreamModel, signal);
  for (const choice of final.choices) {
    yield {
      id: final.id,
      object: 'chat.completion.chunk',
      created: final.created,
      model: final.model,
      choices: [
        {
          index: choice.index,
          delta: {
            role: 'assistant',
            ...(choice.message.content ? { content: choice.message.content } : {}),
            ...(choice.message.tool_calls ? { tool_calls: choice.message.tool_calls } : {}),
          },
          finish_reason: choice.finish_reason,
        },
      ],
      ...(final.usage ? { usage: final.usage } : {}),
    };
  }
}
