import { createHash } from 'node:crypto';
import type { CredentialVault } from '@omnihilbras/core';
import { openMcpSecrets } from '../mcp-secrets.ts';

export const PROTOCOL_VERSION = '2025-06-18';
export const CLIENT_NAME = 'omnihilbras-gateway';
export const MAX_TOOLS_PER_SERVER = 200;
export const MAX_TOOL_PAGES = 10;
export const MAX_RESULT_BYTES = 64 * 1024;
export const SURFACE_TTL_MS = 60_000;
export const FAILURE_COOLDOWN_MS = 30_000;
export const MAX_ROUNDS = 4;
export const HEADER_NAME = /^[A-Za-z0-9-]{1,64}$/;

export interface McpRow {
  id: string;
  name: string;
  transport: string;
  config: string;
  enabled: number;
  created_at: string;
}

export interface McpSpec {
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

export interface McpTool {
  name: string;
  description?: string;
  inputSchema: Record<string, unknown>;
}

export type JsonRpcResponse = {
  id?: number | string | null;
  result?: unknown;
  error?: { code?: number; message?: string };
};

export class McpError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'McpError';
  }
}

export function parseConfig(row: McpRow, vault?: CredentialVault): McpSpec {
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

export function signature(spec: McpSpec): string {
  return createHash('sha256').update(JSON.stringify(spec)).digest('hex').slice(0, 16);
}

export function httpUrl(value: string | undefined): string {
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

export function safeHeaders(value: Record<string, string> | undefined): Record<string, string> {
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
