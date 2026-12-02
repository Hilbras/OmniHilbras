/**
 * An outbound Model Context Protocol client.
 *
 * This is the half that did not exist: the gateway could be *called by* an MCP client (`/v1/mcp`) and could bridge a
 * browser to a stdio child (`/v1/mcp/plugins`), but nothing ever connected to an MCP server to bring its tools into a
 * provider request. This module is that connection, and it owns both transports the protocol defines for local use:
 *
 * - **stdio** — a child process speaking newline-delimited JSON-RPC on stdin/stdout. The command is operator state
 *   (`shell: false`, an argv array), never request data, for the same reason the plugin bridge insists on it.
 * - **Streamable HTTP** — one POST per JSON-RPC message, a JSON or SSE answer, and an `Mcp-Session-Id` that must be
 *   echoed after `initialize`.
 *
 * The client is deliberately narrow: initialize, tools/list, tools/call, close. It does not implement resources,
 * prompts, sampling or server-initiated streams, and it says so rather than pretending those calls would work. A
 * server that needs them is not a server whose tools this gateway can run.
 *
 * Every result is bounded before it reaches a model: an MCP tool that returns a hundred megabytes of log is a prompt
 * that costs a fortune and a turn that never finishes. `MAX_RESULT_BYTES` is the same order as the local tools' cap.
 */

import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { isAbsolute } from 'node:path';
import { gatewayBuild } from './build-info.js';

/** The protocol version this client speaks. Servers answer with theirs; we accept it and do not police it. */
const CLIENT_PROTOCOL_VERSION = '2025-06-18';
const CLIENT_NAME = 'omnihilbras-gateway';
/** Tools from one server, across all pages. A server with more than this is not a tool surface a turn can carry. */
export const MAX_TOOLS_PER_SERVER = 500;
/** Pages followed on `tools/list`; a server that paginates past this is refused rather than followed forever. */
const MAX_TOOL_PAGES = 20;
/** The largest tool result text a model may receive from one call. */
export const MAX_RESULT_BYTES = 64 * 1024;
/** Header names a remote MCP server may name, so a stored config cannot inject a second header line. */
const HEADER_NAME = /^[A-Za-z0-9-]{1,64}$/;

export type McpTransport = 'stdio' | 'http';

export type McpServerSpec = {
  id: string;
  transport: McpTransport;
  command?: string;
  args?: readonly string[];
  env?: Readonly<Record<string, string>>;
  cwd?: string;
  url?: string;
  headers?: Readonly<Record<string, string>>;
  timeoutMs?: number;
};

export type McpTool = {
  /** The server's own tool name, unqualified. */
  name: string;
  description?: string;
  inputSchema: Record<string, unknown>;
};

export type McpCallResult = { content: string; isError: boolean };

export class McpProtocolError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message);
    this.name = 'McpProtocolError';
  }
}

type JsonRpcRequest = { jsonrpc: '2.0'; id: number; method: string; params?: unknown };
type JsonRpcNotification = { jsonrpc: '2.0'; method: string; params?: unknown };
type JsonRpcResponse = { jsonrpc?: string; id?: number | string | null; result?: unknown; error?: { code?: number; message?: string } };

type Pending = {
  resolve: (message: JsonRpcResponse) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
};

function boundedJson(value: unknown, maxBytes = 4_096): string {
  let text: string;
  try {
    text = JSON.stringify(value);
  } catch {
    text = String(value);
  }
  return text.length > maxBytes ? `${text.slice(0, maxBytes)}…` : text;
}

/** The server's answer to a JSON-RPC `error` member, so a failed tool reads as a failed tool. */
function rpcFailure(response: JsonRpcResponse): Error {
  const message = typeof response.error?.message === 'string' && response.error.message ? response.error.message : 'the server returned a JSON-RPC error';
  const code = typeof response.error?.code === 'number' ? ` (${response.error.code})` : '';
  return new McpProtocolError(`${message}${code}`);
}

function parseJson(text: string, what: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new McpProtocolError(`${what} is not JSON: ${text.slice(0, 200)}`);
  }
}

/**
 * The text a model receives for one `tools/call` result.
 *
 * `content` is a list of typed blocks. Only text is forwarded verbatim; an image or a resource is named by type and
 * size rather than inlined, because base64 in a prompt is a cost with no reader. `structuredContent`, which newer
 * servers send beside `content`, is appended as JSON when there is no text block to carry it.
 */
export function flattenToolResult(result: unknown, maxBytes = MAX_RESULT_BYTES): McpCallResult {
  const record = result && typeof result === 'object' ? result as Record<string, unknown> : {};
  const isError = record.isError === true;
  const parts: string[] = [];
  if (Array.isArray(record.content)) {
    for (const item of record.content) {
      if (!item || typeof item !== 'object') continue;
      const block = item as Record<string, unknown>;
      if (block.type === 'text' && typeof block.text === 'string') {
        parts.push(block.text);
      } else if (block.type === 'image') {
        const mime = typeof block.mimeType === 'string' ? block.mimeType : 'image';
        const data = typeof block.data === 'string' ? block.data : '';
        parts.push(`[image: ${mime}, ${data.length} base64 characters, not inlined]`);
      } else if (block.type === 'audio') {
        const mime = typeof block.mimeType === 'string' ? block.mimeType : 'audio';
        parts.push(`[audio: ${mime}, not inlined]`);
      } else if (block.type === 'resource') {
        const resource = block.resource && typeof block.resource === 'object' ? block.resource as Record<string, unknown> : {};
        const uri = typeof resource.uri === 'string' ? resource.uri : 'resource';
        if (typeof resource.text === 'string') parts.push(`[resource: ${uri}]\n${resource.text}`);
        else parts.push(`[resource: ${uri}, binary payload not inlined]`);
      } else if (block.type === 'resource_link' && typeof block.uri === 'string') {
        parts.push(`[resource link: ${block.uri}]`);
      }
    }
  }
  if (parts.length === 0) {
    if (record.structuredContent !== undefined) parts.push(JSON.stringify(record.structuredContent));
    else if (record.content !== undefined) parts.push(boundedJson(record.content));
  }
  let text = parts.join('\n\n');
  const bytes = Buffer.byteLength(text, 'utf8');
  if (bytes > maxBytes) {
    const suffix = `\n… [truncated at ${maxBytes} bytes by the gateway]`;
    const slice = Buffer.from(text, 'utf8').subarray(0, Math.max(0, maxBytes - Buffer.byteLength(suffix, 'utf8'))).toString('utf8');
    text = `${slice}${suffix}`;
  }
  return { content: text || '(the tool returned no content)', isError };
}

/** `inputSchema` is optional in the specification; a tool without one accepts an empty object. */
function parseTools(result: unknown): McpTool[] {
  const record = result && typeof result === 'object' ? result as Record<string, unknown> : {};
  const list = Array.isArray(record.tools) ? record.tools : [];
  const tools: McpTool[] = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const tool = item as Record<string, unknown>;
    const name = typeof tool.name === 'string' ? tool.name.trim() : '';
    if (!name) continue;
    const schema = tool.inputSchema && typeof tool.inputSchema === 'object' && !Array.isArray(tool.inputSchema)
      ? tool.inputSchema as Record<string, unknown>
      : { type: 'object', properties: {} };
    tools.push({
      name,
      ...(typeof tool.description === 'string' && tool.description ? { description: tool.description } : {}),
      inputSchema: schema,
    });
    if (tools.length >= MAX_TOOLS_PER_SERVER) break;
  }
  return tools;
}

function nextCursor(result: unknown): string | undefined {
  const record = result && typeof result === 'object' ? result as Record<string, unknown> : {};
  return typeof record.nextCursor === 'string' && record.nextCursor ? record.nextCursor : undefined;
}

/**
 * A stdio child speaking line-delimited JSON-RPC.
 *
 * stdout is the protocol channel; anything that is not a JSON object is dropped rather than forwarded. stderr is the
 * server's log, and goes to the gateway's console with the server id, never into a model turn.
 */
class StdioTransport {
  private child?: ChildProcessWithoutNullStreams;
  private buffer = '';
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private closed = false;

  constructor(private readonly spec: McpServerSpec) {}

  get connected(): boolean {
    return !this.closed && this.child?.exitCode === null;
  }

  async start(): Promise<void> {
    const command = this.spec.command;
    if (!command || !isAbsolute(command)) throw new McpProtocolError('A stdio MCP server needs an absolute command.');
    const env = { ...process.env, ...(this.spec.env ?? {}) };
    let child: ChildProcessWithoutNullStreams;
    try {
      child = spawn(command, [...(this.spec.args ?? [])], {
        shell: false,
        stdio: ['pipe', 'pipe', 'pipe'],
        env,
        ...(this.spec.cwd ? { cwd: this.spec.cwd } : {}),
      }) as ChildProcessWithoutNullStreams;
    } catch (error) {
      throw new McpProtocolError(`Could not start the MCP server: ${error instanceof Error ? error.message : String(error)}`);
    }
    this.child = child;
    child.on('error', (error) => this.fail(new McpProtocolError(`MCP server process error: ${error.message}`)));
    child.stdout.on('data', (chunk: Buffer) => this.ingest(chunk.toString('utf8')));
    child.stderr.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8').trim();
      if (text) console.warn(`[mcp:${this.spec.id}] ${text}`);
    });
    child.on('exit', (code, signal) => {
      this.fail(new McpProtocolError(`MCP server exited (${signal ?? code ?? 'unknown'}).`));
    });
    // A child that dies because its stdin closed is not an unhandled error event.
    child.stdin.on('error', (error) => this.fail(new McpProtocolError(`MCP server stdin failed: ${error.message}`)));
  }

  private ingest(text: string): void {
    this.buffer += text;
    let newline = this.buffer.indexOf('\n');
    while (newline >= 0) {
      const line = this.buffer.slice(0, newline).trim();
      this.buffer = this.buffer.slice(newline + 1);
      newline = this.buffer.indexOf('\n');
      if (!line) continue;
      let message: JsonRpcResponse;
      try {
        const parsed = JSON.parse(line);
        if (!parsed || typeof parsed !== 'object') continue;
        message = parsed as JsonRpcResponse;
      } catch {
        continue;
      }
      // A server notification has no id; this client has no handler for one and drops it rather than
      // resolving the wrong pending request.
      if (message.id === undefined || message.id === null) continue;
      const id = typeof message.id === 'number' ? message.id : Number(message.id);
      const pending = this.pending.get(id);
      if (!pending) continue;
      this.pending.delete(id);
      clearTimeout(pending.timer);
      pending.resolve(message);
    }
  }

  private fail(error: Error): void {
    if (this.closed) return;
    this.closed = true;
    for (const [id, pending] of this.pending) {
      this.pending.delete(id);
      clearTimeout(pending.timer);
      pending.reject(error);
    }
  }

  request(method: string, params: unknown, timeoutMs: number): Promise<JsonRpcResponse> {
    if (!this.child || this.closed) return Promise.reject(new McpProtocolError('The MCP server is not running.'));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new McpProtocolError(`The MCP server did not answer ${method} within ${timeoutMs} ms.`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      const message: JsonRpcRequest = { jsonrpc: '2.0', id, method, ...(params === undefined ? {} : { params }) };
      this.child!.stdin.write(`${JSON.stringify(message)}\n`, (error) => {
        if (!error) return;
        const pending = this.pending.get(id);
        if (!pending) return;
        this.pending.delete(id);
        clearTimeout(pending.timer);
        pending.reject(new McpProtocolError(`Could not write to the MCP server: ${error.message}`));
      });
    });
  }

  notify(method: string, params?: unknown): void {
    if (!this.child || this.closed || !this.child.stdin.writable) return;
    const message: JsonRpcNotification = { jsonrpc: '2.0', method, ...(params === undefined ? {} : { params }) };
    this.child.stdin.write(`${JSON.stringify(message)}\n`);
  }

  async close(): Promise<void> {
    this.closed = true;
    for (const [id, pending] of this.pending) {
      this.pending.delete(id);
      clearTimeout(pending.timer);
      pending.reject(new McpProtocolError('The MCP client was closed.'));
    }
    const child = this.child;
    this.child = undefined;
    if (!child || child.exitCode !== null) return;
    try { child.stdin.end(); } catch { /* already gone */ }
    try { child.kill(); } catch { /* already gone */ }
  }
}

/**
 * A remote server over Streamable HTTP.
 *
 * One POST per message. A JSON body is one answer; a `text/event-stream` body is read until the answer carrying our
 * id arrives, then the reader is cancelled — a server may keep the stream open for messages this client has no
 * handler for, and holding it open would turn every tool call into a hung socket.
 */
class HttpTransport {
  private nextId = 1;
  private sessionId?: string;
  private protocolVersion?: string;

  constructor(private readonly spec: McpServerSpec) {}

  get connected(): boolean {
    return true;
  }

  private headers(): Record<string, string> {
    return {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      ...(this.sessionId ? { 'mcp-session-id': this.sessionId } : {}),
      ...(this.protocolVersion ? { 'mcp-protocol-version': this.protocolVersion } : {}),
      ...(this.spec.headers ?? {}),
    };
  }

  async request(method: string, params: unknown, timeoutMs: number): Promise<JsonRpcResponse> {
    const url = this.spec.url;
    if (!url) throw new McpProtocolError('An HTTP MCP server needs a URL.');
    const id = this.nextId++;
    const message: JsonRpcRequest = { jsonrpc: '2.0', id, method, ...(params === undefined ? {} : { params }) };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      let response: Response;
      try {
        response = await fetch(url, { method: 'POST', headers: this.headers(), body: JSON.stringify(message), signal: controller.signal });
      } catch (error) {
        if (controller.signal.aborted) throw new McpProtocolError(`The MCP server did not answer ${method} within ${timeoutMs} ms.`);
        throw new McpProtocolError(`Could not reach the MCP server: ${error instanceof Error ? error.message : String(error)}`);
      }
      const session = response.headers.get('mcp-session-id');
      if (session) this.sessionId = session;
      if (!response.ok) {
        const body = Buffer.from(await response.arrayBuffer()).subarray(0, 2_000).toString('utf8');
        throw new McpProtocolError(`The MCP server answered ${response.status} for ${method}: ${body || response.statusText}`, response.status);
      }
      const contentType = response.headers.get('content-type') ?? '';
      if (contentType.includes('text/event-stream')) {
        return await this.readEventStream(response, id, controller, timeoutMs);
      }
      const text = await response.text();
      if (!text.trim()) throw new McpProtocolError(`The MCP server returned an empty answer for ${method}.`);
      const parsed = parseJson(text, `The answer to ${method}`);
      // A JSON-RPC batch is legal on the wire; this client sent one request, so a batch is a server this
      // client cannot use rather than a response to guess at.
      if (Array.isArray(parsed)) throw new McpProtocolError(`The MCP server answered ${method} with a batch.`);
      if (parsed && typeof parsed === 'object') {
        const envelope = parsed as JsonRpcResponse;
        if (envelope.id !== undefined && Number(envelope.id) !== id) throw new McpProtocolError(`The MCP server answered a different request (${String(envelope.id)}) to ${method}.`);
        return envelope;
      }
      throw new McpProtocolError(`The MCP server answered ${method} with an unusable body.`);
    } finally {
      clearTimeout(timer);
    }
  }

  private async readEventStream(response: Response, id: number, controller: AbortController, timeoutMs: number): Promise<JsonRpcResponse> {
    if (!response.body) throw new McpProtocolError(`The MCP server streamed no body within ${timeoutMs} ms.`);
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n');
        let boundary = buffer.indexOf('\n\n');
        while (boundary >= 0) {
          const block = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          boundary = buffer.indexOf('\n\n');
          const data = block
            .split('\n')
            .filter((line) => line.startsWith('data:'))
            .map((line) => line.slice(5).trimStart())
            .join('\n');
          if (!data) continue;
          let parsed: unknown;
          try { parsed = JSON.parse(data); } catch { continue; }
          if (!parsed || typeof parsed !== 'object') continue;
          const envelope = parsed as JsonRpcResponse;
          if (envelope.id === undefined || envelope.id === null) continue;
          if (Number(envelope.id) !== id) continue;
          return envelope;
        }
      }
      throw new McpProtocolError('The MCP server closed its stream before answering.');
    } finally {
      try { controller.abort(); } catch { /* already done */ }
      try { await reader.cancel(); } catch { /* already closed */ }
    }
  }

  async notify(method: string, params?: unknown): Promise<void> {
    const url = this.spec.url;
    if (!url) return;
    const message: JsonRpcNotification = { jsonrpc: '2.0', method, ...(params === undefined ? {} : { params }) };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5_000);
    try {
      await fetch(url, { method: 'POST', headers: this.headers(), body: JSON.stringify(message), signal: controller.signal });
    } catch {
      // A notification has no answer and no caller waiting on it. A server that never acknowledged it is
      // still usable for calls; failing initialize over an unacknowledged notification would overstate it.
    } finally {
      clearTimeout(timer);
    }
  }

  setProtocolVersion(version: string): void {
    this.protocolVersion = version;
  }

  async close(): Promise<void> {
    this.sessionId = undefined;
  }
}

/** The bodies a server may send that are not a tool answer, kept out of `flattenToolResult`. */
function assertObject(value: unknown, what: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new McpProtocolError(`${what} is not an object.`);
  return value as Record<string, unknown>;
}

export class McpClient {
  private transport?: StdioTransport | HttpTransport;
  private tools = new Map<string, McpTool>();
  private initialized = false;
  private closed = false;

  constructor(private readonly spec: McpServerSpec) {}

  get id(): string {
    return this.spec.id;
  }

  get connected(): boolean {
    return !this.closed && this.initialized && (this.transport?.connected ?? false);
  }

  private get timeout(): number {
    return this.spec.timeoutMs ?? 20_000;
  }

  async connect(): Promise<void> {
    if (this.closed) throw new McpProtocolError('The MCP client was closed.');
    if (this.initialized) return;
    const transport = this.spec.transport === 'stdio' ? new StdioTransport(this.spec) : new HttpTransport(this.spec);
    this.transport = transport;
    if (transport instanceof StdioTransport) await transport.start();
    const result = await transport.request('initialize', {
      protocolVersion: CLIENT_PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: CLIENT_NAME, version: gatewayBuild().version },
    }, this.timeout);
    if (result.error) throw rpcFailure(result);
    const negotiated = assertObject(result.result, 'The initialize result');
    const version = typeof negotiated.protocolVersion === 'string' ? negotiated.protocolVersion : CLIENT_PROTOCOL_VERSION;
    if (transport instanceof HttpTransport) transport.setProtocolVersion(version);
    await transport.notify('notifications/initialized');
    this.initialized = true;
  }

  async listTools(): Promise<McpTool[]> {
    await this.connect();
    const transport = this.transport;
    if (!transport) throw new McpProtocolError('The MCP client is not connected.');
    const all: McpTool[] = [];
    const seen = new Set<string>();
    let cursor: string | undefined;
    for (let page = 0; page < MAX_TOOL_PAGES; page += 1) {
      const result = await transport.request('tools/list', cursor ? { cursor } : {}, this.timeout);
      if (result.error) throw rpcFailure(result);
      for (const tool of parseTools(result.result)) {
        if (seen.has(tool.name)) continue;
        seen.add(tool.name);
        all.push(tool);
        if (all.length >= MAX_TOOLS_PER_SERVER) break;
      }
      if (all.length >= MAX_TOOLS_PER_SERVER) break;
      cursor = nextCursor(result.result);
      if (!cursor) break;
    }
    this.tools = new Map(all.map((tool) => [tool.name, tool]));
    return all;
  }

  async callTool(name: string, args: unknown): Promise<McpCallResult> {
    await this.connect();
    const call = async (): Promise<McpCallResult> => {
      const transport = this.transport;
      if (!transport) throw new McpProtocolError('The MCP client is not connected.');
      const result = await transport.request('tools/call', { name, arguments: args && typeof args === 'object' ? args : {} }, this.timeout);
      if (result.error) return { content: rpcFailure(result).message, isError: true };
      return flattenToolResult(result.result);
    };
    try {
      return await call();
    } catch (error) {
      /**
       * A Streamable HTTP server may expire a session and answer 404. The client reconnects exactly once —
       * more than once would be a retry loop against a server that keeps refusing, and a call that ran twice
       * is worse than a stated failure.
       */
      if (error instanceof McpProtocolError && error.status === 404 && this.spec.transport === 'http') {
        this.initialized = false;
        const previous = this.transport;
        this.transport = undefined;
        if (previous instanceof HttpTransport) await previous.close().catch(() => undefined);
        await this.connect();
        return await call();
      }
      throw error;
    }
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.initialized = false;
    const transport = this.transport;
    if (transport instanceof HttpTransport) {
      // Best effort: a server that keeps the session open is its own choice; the client sends no DELETE.
      await transport.close().catch(() => undefined);
    } else if (transport) {
      await transport.close().catch(() => undefined);
    }
    this.transport = undefined;
  }
}

/**
 * Header names are validated at save time; this is the same pattern the store uses, exported for the route.
 */
export function isSafeHeaderName(name: string): boolean {
  return HEADER_NAME.test(name);
}
