/**
 * The gateway's live MCP tool surface.
 *
 * Owns three things the rest of the system must not each decide:
 *
 * 1. **Which servers are usable.** A server that failed to start is a status with an error, not an empty tool list
 *    that reads as "this server has no tools". The error is retained and reported, and a failed server is not
 *    retried on every request — a dead child would otherwise add its timeout to every turn.
 * 2. **How a tool is named on the wire.** A model sees `mcp__<server>__<tool>`: provider-safe, namespaced, and stable.
 *    Two servers may expose the same tool name; two tools of one server may sanitise to the same name. Both are
 *    resolved here, once, with a hash suffix, and the registry keeps the exact mapping back to the server's own name.
 * 3. **Execution.** A returned call is matched against that map and sent to the right server, with the arguments the
 *    model produced. Nothing about the request can name a command, a URL, or another server.
 *
 * Discovery is cached. A request path cannot wait on a slow server every turn, so an expired cache is refreshed in the
 * background and the previous surface keeps serving until the refresh lands. The first request after a server is added
 * does wait for its `initialize` + `tools/list`, because there is no previous surface to serve — that is the one
 * moment where paying the handshake is the only honest option.
 */

import { createHash } from 'node:crypto';
import { McpClient, MAX_RESULT_BYTES, type McpCallResult, type McpServerSpec, type McpTool } from './mcp-client.js';
import type { McpServer, McpServerStore } from './mcp-servers.js';

/** One tool as it is offered to a provider: a qualified name, a description and the server's own input schema. */
export type McpSurfaceTool = {
  name: string;
  description?: string;
  parameters: Record<string, unknown>;
  serverId: string;
  /** The server's own name, used for `tools/call`. */
  toolName: string;
};

export type McpServerStatus = {
  id: string;
  name?: string;
  transport: 'stdio' | 'http';
  enabled: boolean;
  connected: boolean;
  toolCount: number;
  /** Tool names as the server reported them, bounded for a status response. */
  tools?: string[];
  lastError?: string;
  lastCheckedAt?: string;
  latencyMs?: number;
};

export type McpTestResult = {
  ok: boolean;
  latencyMs: number;
  tools: { name: string; description?: string }[];
  error?: string;
};

type ClientEntry = {
  client: McpClient;
  signature: string;
  tools: McpTool[];
  connectedAt: number;
  latencyMs: number;
};

type Failure = { message: string; at: number };

const SURFACE_TTL_MS = 60_000;
/** A server that just failed is not retried on every request in the next window. */
const FAILURE_COOLDOWN_MS = 30_000;
const DEFAULT_MAX_TOOLS = 200;
const MAX_STATUS_TOOL_NAMES = 200;

function signatureOf(server: McpServer): string {
  return createHash('sha256').update(JSON.stringify({
    transport: server.transport,
    command: server.command,
    args: server.args,
    env: server.env,
    cwd: server.cwd,
    url: server.url,
    headers: server.headers,
    tools: server.tools,
    timeoutMs: server.timeoutMs,
  })).digest('hex').slice(0, 16);
}

function specOf(server: McpServer): McpServerSpec {
  return {
    id: server.id,
    transport: server.transport,
    ...(server.command ? { command: server.command } : {}),
    args: server.args,
    ...(server.env ? { env: server.env } : {}),
    ...(server.cwd ? { cwd: server.cwd } : {}),
    ...(server.url ? { url: server.url } : {}),
    ...(server.headers ? { headers: server.headers } : {}),
    timeoutMs: server.timeoutMs,
  };
}

function allowedByPolicy(server: McpServer, toolName: string): boolean {
  if (server.tools.deny?.includes(toolName)) return false;
  if (server.tools.allow && !server.tools.allow.includes(toolName)) return false;
  return true;
}

/** Provider-safe characters only, within the 64-character limit total, with the server id reserved. */
function qualifiedName(serverId: string, toolName: string, taken: ReadonlySet<string>): string {
  const budget = 64 - 'mcp__'.length - serverId.length - '__'.length;
  const sanitized = toolName.replace(/[^A-Za-z0-9_-]/g, '_') || 'tool';
  const hash = createHash('sha256').update(`${serverId}\u0000${toolName}`).digest('hex').slice(0, 6);
  const build = (base: string) => `mcp__${serverId}__${base}`.slice(0, 64);
  let candidate = build(sanitized.slice(0, budget));
  if (taken.has(candidate)) candidate = build(`${sanitized.slice(0, Math.max(1, budget - hash.length - 1))}_${hash}`);
  let counter = 2;
  while (taken.has(candidate)) {
    const suffix = `_${hash.slice(0, 4)}_${counter}`;
    candidate = build(`${sanitized.slice(0, Math.max(1, budget - suffix.length))}${suffix}`);
    counter += 1;
  }
  return candidate;
}

function boundedError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.length > 1_000 ? `${message.slice(0, 1_000)}…` : message;
}

function boundResult(result: McpCallResult, maxBytes: number): McpCallResult {
  const bytes = Buffer.byteLength(result.content, 'utf8');
  if (bytes <= maxBytes) return result;
  const suffix = `\n… [truncated at ${maxBytes} bytes by the gateway]`;
  const slice = Buffer.from(result.content, 'utf8').subarray(0, Math.max(0, maxBytes - Buffer.byteLength(suffix, 'utf8'))).toString('utf8');
  return { content: `${slice}${suffix}`, isError: result.isError };
}

export type McpRegistryOptions = {
  store: McpServerStore;
  /** The operator kill switch (`OMNIHILBRAS_MCP=off`). Absent or true means enabled. */
  enabled?: boolean;
  /** A ceiling on the gateway's whole MCP surface, across servers. */
  maxTools?: number;
  /** Tool-result cap; the client default applies when absent. */
  maxResultBytes?: number;
  logger?: (message: string) => void;
};

export class McpRegistry {
  private readonly clients = new Map<string, ClientEntry>();
  private readonly statuses = new Map<string, McpServerStatus>();
  private readonly failures = new Map<string, Failure>();
  private surfaces: McpSurfaceTool[] = [];
  private byName = new Map<string, McpSurfaceTool>();
  private builtAt = 0;
  private building?: Promise<void>;
  private closed = false;

  constructor(private readonly options: McpRegistryOptions) {}

  /** The registry document. Reads are safe at any time; writes should be followed by `invalidate`. */
  get store(): McpServerStore {
    return this.options.store;
  }

  get enabled(): boolean {
    return this.options.enabled !== false && !this.closed;
  }

  private get logger(): (message: string) => void {
    return this.options.logger ?? ((message) => console.warn(message));
  }

  private get maxTools(): number {
    return this.options.maxTools && this.options.maxTools > 0 ? this.options.maxTools : DEFAULT_MAX_TOOLS;
  }

  private get maxResultBytes(): number {
    return this.options.maxResultBytes && this.options.maxResultBytes > 0 ? this.options.maxResultBytes : MAX_RESULT_BYTES;
  }

  /**
   * The current surface, refreshing when the cache is old.
   *
   * The stale surface is returned while a refresh runs in the background, so a provider turn is never held hostage by
   * a server that stopped answering. A failed refresh records the error and keeps what was already known.
   */
  async surface(): Promise<readonly McpSurfaceTool[]> {
    if (!this.enabled) return [];
    if (this.building) {
      await this.building;
      return this.surfaces;
    }
    const stale = Date.now() - this.builtAt > SURFACE_TTL_MS;
    if (this.builtAt === 0) {
      await this.rebuild();
    } else if (stale) {
      void this.rebuild().catch((error) => this.logger(`[mcp] surface refresh failed: ${boundedError(error)}`));
    }
    return this.surfaces;
  }

  private rebuild(): Promise<void> {
    if (this.building) return this.building;
    this.building = this.doRebuild().finally(() => { this.building = undefined; });
    return this.building;
  }

  private async connectServer(server: McpServer): Promise<ClientEntry> {
    const started = Date.now();
    const client = new McpClient(specOf(server));
    try {
      await client.connect();
      const tools = await client.listTools();
      const entry: ClientEntry = {
        client,
        signature: signatureOf(server),
        tools,
        connectedAt: Date.now(),
        latencyMs: Date.now() - started,
      };
      this.clients.set(server.id, entry);
      this.failures.delete(server.id);
      this.logger(`[mcp] ${server.id}: connected, ${tools.length} tool(s)`);
      return entry;
    } catch (error) {
      await client.close().catch(() => undefined);
      const message = boundedError(error);
      this.failures.set(server.id, { message, at: Date.now() });
      this.logger(`[mcp] ${server.id}: ${message}`);
      throw error;
    }
  }

  private async doRebuild(): Promise<void> {
    const stored = await this.options.store.list();
    const live = new Set(stored.map((server) => server.id));
    for (const [id, entry] of [...this.clients]) {
      if (!live.has(id) || !stored.find((server) => server.id === id)?.enabled) {
        void entry.client.close();
        this.clients.delete(id);
      }
    }
    for (const id of [...this.statuses.keys()]) if (!live.has(id)) this.statuses.delete(id);
    for (const id of [...this.failures.keys()]) if (!live.has(id)) this.failures.delete(id);

    const nextSurfaces: McpSurfaceTool[] = [];
    const taken = new Set<string>();

    for (const server of stored) {
      if (!server.enabled) {
        this.statuses.set(server.id, {
          id: server.id,
          ...(server.name ? { name: server.name } : {}),
          transport: server.transport,
          enabled: false,
          connected: false,
          toolCount: 0,
        });
        continue;
      }

      let entry = this.clients.get(server.id);
      const signature = signatureOf(server);
      if (entry && entry.signature !== signature) {
        // A changed config means the running child no longer represents what the operator asked for.
        await entry.client.close().catch(() => undefined);
        this.clients.delete(server.id);
        entry = undefined;
      }
      if (!entry) {
        const failure = this.failures.get(server.id);
        if (failure && Date.now() - failure.at < FAILURE_COOLDOWN_MS) {
          this.statuses.set(server.id, {
            id: server.id,
            ...(server.name ? { name: server.name } : {}),
            transport: server.transport,
            enabled: true,
            connected: false,
            toolCount: 0,
            lastError: failure.message,
            lastCheckedAt: new Date(failure.at).toISOString(),
          });
          continue;
        }
        try {
          entry = await this.connectServer(server);
        } catch (error) {
          this.statuses.set(server.id, {
            id: server.id,
            ...(server.name ? { name: server.name } : {}),
            transport: server.transport,
            enabled: true,
            connected: false,
            toolCount: 0,
            lastError: boundedError(error),
            lastCheckedAt: new Date().toISOString(),
          });
          continue;
        }
      }

      let offered = 0;
      const names: string[] = [];
      for (const tool of entry.tools) {
        if (!allowedByPolicy(server, tool.name)) continue;
        if (nextSurfaces.length >= this.maxTools) break;
        const qualified = qualifiedName(server.id, tool.name, taken);
        taken.add(qualified);
        const description = [
          `MCP server "${server.name ?? server.id}" tool "${tool.name}".`,
          tool.description,
        ].filter(Boolean).join(' ');
        nextSurfaces.push({
          name: qualified,
          description: description.length > 2_000 ? `${description.slice(0, 1_999)}…` : description,
          parameters: tool.inputSchema,
          serverId: server.id,
          toolName: tool.name,
        });
        offered += 1;
        if (names.length < MAX_STATUS_TOOL_NAMES) names.push(tool.name);
      }
      this.statuses.set(server.id, {
        id: server.id,
        ...(server.name ? { name: server.name } : {}),
        transport: server.transport,
        enabled: true,
        connected: entry.client.connected,
        toolCount: offered,
        ...(names.length ? { tools: names } : {}),
        lastCheckedAt: new Date(entry.connectedAt).toISOString(),
        latencyMs: entry.latencyMs,
      });
    }

    this.surfaces = nextSurfaces;
    this.byName = new Map(nextSurfaces.map((tool) => [tool.name, tool]));
    this.builtAt = Date.now();
  }

  /**
   * Forgets one server (or every server) after a registry write.
   *
   * The stored config changed, so the cached surface and any running child are stale by definition. The next
   * `surface()` reconnects from the new record; a server that was deleted has its status removed with it.
   */
  async invalidate(id?: string): Promise<void> {
    const ids = id ? [id] : [...this.clients.keys()];
    for (const entryId of ids) {
      const entry = this.clients.get(entryId);
      this.clients.delete(entryId);
      this.failures.delete(entryId);
      if (entry) await entry.client.close().catch(() => undefined);
    }
    if (id) this.statuses.delete(id);
    this.surfaces = id ? this.surfaces.filter((tool) => tool.serverId !== id) : [];
    this.byName = new Map(this.surfaces.map((tool) => [tool.name, tool]));
    this.builtAt = 0;
  }

  /**
   * What is known about each recorded server, **without connecting**.
   *
   * The management page must not wait 20 s per unreachable server before it can render. A server no request has
   * needed yet is honestly "not tested"; Test is the button that forces a measurement, and an inference turn that
   * uses the surface fills this in as a side effect.
   */
  async status(): Promise<McpServerStatus[]> {
    const stored = await this.options.store.list();
    return stored.map((server) => this.statuses.get(server.id) ?? {
      id: server.id,
      ...(server.name ? { name: server.name } : {}),
      transport: server.transport,
      enabled: server.enabled,
      connected: false,
      toolCount: 0,
    });
  }

  /**
   * Force a connection and a fresh list for one server.
   *
   * This is the dashboard's Test action, and it is a real request to the server: the result is exactly what the
   * gateway observed, including the failure. It deliberately ignores the failure cooldown — an operator pressing Test
   * is asking for a new measurement, not a reminder of the old one.
   */
  async test(id: string): Promise<McpTestResult> {
    const server = await this.options.store.get(id);
    if (!server) throw new Error(`MCP server "${id}" is not registered.`);
    const previous = this.clients.get(id);
    if (previous) {
      await previous.client.close().catch(() => undefined);
      this.clients.delete(id);
    }
    const started = Date.now();
    try {
      const entry = await this.connectServer(server);
      this.statuses.set(id, {
        id,
        ...(server.name ? { name: server.name } : {}),
        transport: server.transport,
        enabled: server.enabled,
        connected: true,
        toolCount: entry.tools.length,
        tools: entry.tools.slice(0, MAX_STATUS_TOOL_NAMES).map((tool) => tool.name),
        lastCheckedAt: new Date().toISOString(),
        latencyMs: entry.latencyMs,
      });
      this.builtAt = 0;
      return {
        ok: true,
        latencyMs: Date.now() - started,
        tools: entry.tools.map((tool) => ({ name: tool.name, ...(tool.description ? { description: tool.description.slice(0, 500) } : {}) })),
      };
    } catch (error) {
      this.statuses.set(id, {
        id,
        ...(server.name ? { name: server.name } : {}),
        transport: server.transport,
        enabled: server.enabled,
        connected: false,
        toolCount: 0,
        lastError: boundedError(error),
        lastCheckedAt: new Date().toISOString(),
        latencyMs: Date.now() - started,
      });
      this.builtAt = 0;
      return { ok: false, latencyMs: Date.now() - started, tools: [], error: boundedError(error) };
    }
  }

  /** Execute one qualified call. Unknown names and transport failures answer as an error *result*, not a throw. */
  async execute(qualified: string, argumentsText: string): Promise<McpCallResult> {
    await this.surface();
    const tool = this.byName.get(qualified);
    if (!tool) return { content: `The MCP tool "${qualified}" is not currently available.`, isError: true };
    const entry = this.clients.get(tool.serverId);
    if (!entry) return { content: `MCP server "${tool.serverId}" is not connected.`, isError: true };
    let parsed: unknown = {};
    if (argumentsText.trim()) {
      try {
        parsed = JSON.parse(argumentsText);
      } catch {
        return { content: `The arguments for "${qualified}" are not valid JSON.`, isError: true };
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { content: `The arguments for "${qualified}" must be a JSON object.`, isError: true };
      }
    }
    try {
      return boundResult(await entry.client.callTool(tool.toolName, parsed), this.maxResultBytes);
    } catch (error) {
      // A dead client is evicted so the next request reconnects instead of failing forever on a process that exited.
      if (!entry.client.connected) {
        this.clients.delete(tool.serverId);
        this.failures.set(tool.serverId, { message: boundedError(error), at: Date.now() });
        this.builtAt = 0;
      }
      return { content: `MCP tool "${qualified}" failed: ${boundedError(error)}`, isError: true };
    }
  }

  /** Close everything; the gateway's shutdown path calls this so no child outlives it. */
  async closeAll(): Promise<void> {
    this.closed = true;
    const entries = [...this.clients.values()];
    this.clients.clear();
    this.surfaces = [];
    this.byName.clear();
    this.failures.clear();
    await Promise.all(entries.map((entry) => entry.client.close().catch(() => undefined)));
  }
}
