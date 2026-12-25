import { type ChildProcessWithoutNullStreams, spawn } from 'node:child_process';
import { isAbsolute } from 'node:path';
import { providerFetch } from '@omnihilbras/providers';
import { flattenResult } from './flatten.ts';
import {
  CLIENT_NAME,
  httpUrl,
  type JsonRpcResponse,
  MAX_TOOL_PAGES,
  MAX_TOOLS_PER_SERVER,
  McpError,
  type McpSpec,
  type McpTool,
  PROTOCOL_VERSION,
  safeHeaders,
} from './types.ts';

export interface Session {
  initialize(): Promise<void>;
  listTools(): Promise<McpTool[]>;
  call(name: string, args: Record<string, unknown>): Promise<{ content: string; isError: boolean }>;
  close(): void;
}

export class StdioSession implements Session {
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

export class HttpSession implements Session {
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
