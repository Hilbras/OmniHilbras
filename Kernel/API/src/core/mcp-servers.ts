/**
 * The operator's registry of MCP servers, and nothing else.
 *
 * This is *configuration*: which servers exist, how to reach them, and which of their tools may be offered to a model.
 * It does not connect to anything — `mcp-client.ts` owns the wire and `mcp-registry.ts` owns the lifetime — so a
 * corrupt record can make one server unreachable without making the gateway unstartable, the same failure direction
 * every other store here has chosen.
 *
 * A header value is a credential for a remote server and is never returned by a route; `publicMcpServer()` is the one
 * projection that decides what a response may say, and it reports names, never values.
 */

import { isAbsolute } from 'node:path';
import { createStateDocument, type StateDocument } from './state-document.js';
import { isSafeHeaderName, type McpTransport } from './mcp-client.js';

export type McpServerToolsPolicy = {
  /** When present, only these server tool names may be offered. */
  allow?: string[];
  /** Server tool names that are never offered, whatever else says otherwise. */
  deny?: string[];
};

export type McpServer = {
  id: string;
  name?: string;
  transport: McpTransport;
  enabled: boolean;
  /** stdio only: absolute executable path, argv, optional environment and working directory. */
  command?: string;
  args: string[];
  env?: Record<string, string>;
  cwd?: string;
  /** http only: the Streamable HTTP endpoint and any operator-supplied headers. */
  url?: string;
  headers?: Record<string, string>;
  tools: McpServerToolsPolicy;
  timeoutMs: number;
  createdAt: string;
  updatedAt: string;
};

/**
 * The writable shape.
 *
 * `headers` absent means "keep the stored headers" and an empty object means "clear them". That asymmetry is the only
 * way an edit form can show `Authorization: (stored)` without either receiving the secret back or silently dropping it
 * when the operator changes an unrelated field.
 */
export type McpServerInput = {
  id: string;
  name?: string;
  transport?: McpTransport;
  enabled?: boolean;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
  url?: string;
  headers?: Record<string, string>;
  tools?: McpServerToolsPolicy;
  timeoutMs?: number;
};

export type McpServersBackupState = McpServersFile;

export interface McpServerStore {
  list(): Promise<McpServer[]>;
  get(id: string): Promise<McpServer | undefined>;
  save(input: McpServerInput): Promise<McpServer>;
  remove(id: string): Promise<boolean>;
  exportState?(): Promise<McpServersBackupState>;
  importState?(state: McpServersBackupState): Promise<void>;
}

type McpServersFile = { version: 1; servers: McpServer[] };

/**
 * A server id is a namespace segment in a tool name, so it is lowercase, short, and delimiter-free.
 *
 * Budget: `mcp__` (5) + id (≤20) + `__` (2) leaves 37 characters for a tool name inside 64.
 */
const ID_PATTERN = /^[a-z][a-z0-9-]{0,19}$/;
const ENV_KEY = /^[A-Za-z_][A-Za-z0-9_]*$/;
const MAX_ARGS = 64;
const MAX_ENV = 64;
const MAX_HEADERS = 32;
const MAX_VALUE_CHARS = 4_096;
const MAX_TOOL_FILTER = 200;
const MAX_TOOL_NAME_CHARS = 200;
const DEFAULT_TIMEOUT_MS = 20_000;
const MIN_TIMEOUT_MS = 1_000;
const MAX_TIMEOUT_MS = 120_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function stringMap(value: unknown, what: string, maxEntries: number, keyPattern: (key: string) => boolean): Record<string, string> | undefined {
  if (value === undefined) return undefined;
  if (!isRecord(value)) throw new Error(`${what} must be an object of string values.`);
  const entries = Object.entries(value);
  if (entries.length > maxEntries) throw new Error(`${what} may have at most ${maxEntries} entries.`);
  const out: Record<string, string> = {};
  for (const [key, raw] of entries) {
    if (!keyPattern(key)) throw new Error(`${what} has an invalid name: ${key}`);
    if (typeof raw !== 'string') throw new Error(`${what}.${key} must be a string.`);
    if (raw.length > MAX_VALUE_CHARS) throw new Error(`${what}.${key} is longer than ${MAX_VALUE_CHARS} characters.`);
    if (/[\r\n\u0000]/.test(raw) && what === 'headers') throw new Error(`${what}.${key} must not contain a newline.`);
    if (raw.includes('\u0000')) throw new Error(`${what}.${key} must not contain a NUL byte.`);
    out[key] = raw;
  }
  return out;
}

function toolFilter(value: unknown, key: 'allow' | 'deny'): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) throw new Error(`tools.${key} must be an array of strings.`);
  if (value.length > MAX_TOOL_FILTER) throw new Error(`tools.${key} may have at most ${MAX_TOOL_FILTER} entries.`);
  const names: string[] = [];
  for (const entry of value) {
    if (typeof entry !== 'string' || !entry.trim()) throw new Error(`tools.${key} must contain non-empty strings.`);
    const name = entry.trim();
    if (name.length > MAX_TOOL_NAME_CHARS) throw new Error(`tools.${key} has a name longer than ${MAX_TOOL_NAME_CHARS} characters.`);
    if (!names.includes(name)) names.push(name);
  }
  return names;
}

function normalizeToolsPolicy(value: unknown, existing?: McpServerToolsPolicy): McpServerToolsPolicy {
  if (value === undefined) return existing ?? {};
  if (!isRecord(value)) throw new Error('tools must be an object with optional allow and deny arrays.');
  const allow = toolFilter(value.allow, 'allow');
  const deny = toolFilter(value.deny, 'deny');
  return { ...(allow ? { allow } : {}), ...(deny ? { deny } : {}) };
}

function normalize(input: McpServerInput, existing?: McpServer): McpServer {
  if (typeof input.id !== 'string' || !ID_PATTERN.test(input.id)) {
    throw new Error('A server id must match ^[a-z][a-z0-9-]{0,19}$ (lowercase letters, digits and dashes).');
  }
  const transport = input.transport ?? existing?.transport ?? (input.command ? 'stdio' : input.url ? 'http' : undefined);
  if (transport !== 'stdio' && transport !== 'http') throw new Error('A server transport must be "stdio" or "http".');

  let command = input.command ?? existing?.command;
  let url = input.url ?? existing?.url;
  if (transport === 'stdio') {
    if (!command || typeof command !== 'string' || !isAbsolute(command)) throw new Error('A stdio server needs an absolute command path.');
    command = command.trim();
    url = undefined;
  } else {
    if (!url || typeof url !== 'string') throw new Error('An HTTP server needs a URL.');
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      throw new Error('The server URL is not a valid URL.');
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error('The server URL must be http:// or https://.');
    url = parsed.toString();
    command = undefined;
  }

  const rawArgs = input.args ?? existing?.args ?? [];
  if (!Array.isArray(rawArgs) || rawArgs.length > MAX_ARGS || !rawArgs.every((arg) => typeof arg === 'string' && arg.length <= MAX_VALUE_CHARS && !arg.includes('\u0000') && !arg.includes('\r') && !arg.includes('\n'))) {
    throw new Error(`args must be at most ${MAX_ARGS} strings of at most ${MAX_VALUE_CHARS} characters, without newlines.`);
  }
  const args = transport === 'stdio' ? [...rawArgs] : [];

  const env = transport === 'stdio'
    ? stringMap(input.env ?? existing?.env, 'env', MAX_ENV, (key) => ENV_KEY.test(key))
    : undefined;
  const headers = transport === 'http'
    ? stringMap(input.headers === undefined ? existing?.headers : input.headers, 'headers', MAX_HEADERS, isSafeHeaderName)
    : undefined;
  const cwd = transport === 'stdio' ? (input.cwd ?? existing?.cwd) : undefined;
  if (cwd !== undefined) {
    if (typeof cwd !== 'string' || !isAbsolute(cwd)) throw new Error('cwd must be an absolute path.');
  }

  const name = input.name === undefined ? existing?.name : input.name;
  if (name !== undefined && (typeof name !== 'string' || name.length > 120)) throw new Error('name must be at most 120 characters.');

  const timeout = input.timeoutMs ?? existing?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  if (!Number.isInteger(timeout) || timeout < MIN_TIMEOUT_MS || timeout > MAX_TIMEOUT_MS) {
    throw new Error(`timeoutMs must be an integer between ${MIN_TIMEOUT_MS} and ${MAX_TIMEOUT_MS}.`);
  }

  const now = new Date().toISOString();
  return {
    id: input.id,
    ...(name?.trim() ? { name: name.trim() } : {}),
    transport,
    enabled: input.enabled ?? existing?.enabled ?? true,
    ...(command ? { command } : {}),
    args,
    ...(env && Object.keys(env).length > 0 ? { env } : {}),
    ...(cwd ? { cwd } : {}),
    ...(url ? { url } : {}),
    ...(headers && Object.keys(headers).length > 0 ? { headers } : {}),
    tools: normalizeToolsPolicy(input.tools, existing?.tools),
    timeoutMs: timeout,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };
}

/** The one projection a route may send. Header and env *values* never leave this module. */
export function publicMcpServer(server: McpServer): Record<string, unknown> {
  const { headers, env, tools, ...rest } = server;
  return {
    ...rest,
    // The policy is `toolPolicy` here because the route's observation of the server's own tool list is
    // `tools`; two different things under one key is how a filter would be mistaken for a measurement.
    toolPolicy: tools,
    headerNames: headers ? Object.keys(headers).sort() : [],
    envNames: env ? Object.keys(env).sort() : [],
  };
}

function isStoredServer(value: unknown): value is McpServer {
  if (!isRecord(value)) return false;
  return typeof value.id === 'string'
    && ID_PATTERN.test(value.id)
    && (value.transport === 'stdio' || value.transport === 'http')
    && typeof value.enabled === 'boolean'
    && Array.isArray(value.args)
    && value.args.every((arg) => typeof arg === 'string')
    && typeof value.timeoutMs === 'number'
    && typeof value.createdAt === 'string'
    && typeof value.updatedAt === 'string'
    && (value.command === undefined || typeof value.command === 'string')
    && (value.url === undefined || typeof value.url === 'string')
    && (value.tools === undefined || isRecord(value.tools));
}

/**
 * Reads a backup section strictly. The load path is tolerant — a corrupt file is an empty registry — because a
 * gateway that refuses to start over an MCP config is worse than one with no MCP tools, but a *backup import* that
 * accepts a record it cannot run would replace a working registry with an unreadable one.
 */
export function parseMcpServersState(value: unknown): McpServersBackupState {
  if (!isRecord(value) || !Array.isArray(value.servers)) throw new Error('The backup\'s MCP server section is not readable.');
  const servers = new Map<string, McpServer>();
  for (const candidate of value.servers) {
    if (!isStoredServer(candidate)) throw new Error('The backup contains an unreadable MCP server.');
    servers.set(candidate.id, normalize(candidate, candidate));
  }
  return { version: 1, servers: [...servers.values()].sort((a, b) => a.id.localeCompare(b.id)) };
}

export class InMemoryMcpServerStore implements McpServerStore {
  private readonly servers = new Map<string, McpServer>();

  async list() { return [...this.servers.values()].sort((a, b) => a.id.localeCompare(b.id)); }
  async get(id: string) { return this.servers.get(id); }
  async save(input: McpServerInput) {
    const next = normalize(input, this.servers.get(input.id));
    this.servers.set(next.id, next);
    return next;
  }
  async remove(id: string) { return this.servers.delete(id); }
  async exportState(): Promise<McpServersBackupState> { return { version: 1, servers: await this.list() }; }
  async importState(state: McpServersBackupState) {
    const next = parseMcpServersState(state);
    this.servers.clear();
    for (const server of next.servers) this.servers.set(server.id, server);
  }
}

export class LocalMcpServerStore implements McpServerStore {
  private readonly document: StateDocument;
  private servers = new Map<string, McpServer>();
  private loaded = false;
  private mutationQueue: Promise<void> = Promise.resolve();

  constructor(options: { directory?: string; path?: string } = {}) {
    this.document = createStateDocument({ directory: options.directory, name: 'mcp-servers', ...(options.path ? { path: options.path } : {}) });
  }

  private async ensureLoaded() {
    if (this.loaded) return;
    try {
      const raw = await this.document.read(4 * 1024 * 1024);
      if (raw) {
        const parsed = JSON.parse(raw) as unknown;
        const list = isRecord(parsed) && Array.isArray(parsed.servers) ? parsed.servers : [];
        // One bad record is skipped, not allowed to hide the rest; the file is operator-editable.
        for (const candidate of list) {
          if (!isStoredServer(candidate)) continue;
          try { this.servers.set(candidate.id, normalize(candidate, candidate)); } catch { /* keep the others */ }
        }
      }
    } catch {
      // A corrupt or unreadable file means an empty registry, and the next write replaces it.
    }
    this.loaded = true;
  }

  private mutate<T>(operation: () => Promise<T>): Promise<T> {
    const run = this.mutationQueue.then(operation, operation);
    this.mutationQueue = run.then(() => undefined, () => undefined);
    return run;
  }

  private async persist() {
    const file: McpServersFile = { version: 1, servers: await this.list() };
    await this.document.write(JSON.stringify(file, null, 2));
  }

  async list() {
    await this.ensureLoaded();
    return [...this.servers.values()].sort((a, b) => a.id.localeCompare(b.id));
  }

  async get(id: string) {
    await this.ensureLoaded();
    return this.servers.get(id);
  }

  save(input: McpServerInput): Promise<McpServer> {
    return this.mutate(async () => {
      await this.ensureLoaded();
      const next = normalize(input, this.servers.get(input.id));
      this.servers.set(next.id, next);
      await this.persist();
      return next;
    });
  }

  remove(id: string): Promise<boolean> {
    return this.mutate(async () => {
      await this.ensureLoaded();
      const existed = this.servers.delete(id);
      if (existed) await this.persist();
      return existed;
    });
  }

  async exportState(): Promise<McpServersBackupState> {
    await this.ensureLoaded();
    return { version: 1, servers: await this.list() };
  }

  async importState(state: McpServersBackupState) {
    const next = parseMcpServersState(state);
    await this.mutate(async () => {
      await this.ensureLoaded();
      this.servers.clear();
      for (const server of next.servers) this.servers.set(server.id, server);
      await this.persist();
    });
  }
}

export { ID_PATTERN as MCP_SERVER_ID_PATTERN };
