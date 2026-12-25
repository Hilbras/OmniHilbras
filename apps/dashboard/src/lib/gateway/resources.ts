import { requestJson } from './core.ts';

export type GatewayOperatorRecord = Record<string, unknown> & { id?: string; name?: string; enabled?: boolean };

async function listOperatorRecords(path: string, signal?: AbortSignal): Promise<GatewayOperatorRecord[]> {
  const response = await requestJson<{ data?: unknown }>(path, { signal });
  return Array.isArray(response.data) ? (response.data as GatewayOperatorRecord[]) : [];
}

export function listGatewayMitm(signal?: AbortSignal) {
  return listOperatorRecords('/v1/mitm', signal);
}
export function listGatewayProxyPools(signal?: AbortSignal) {
  return listOperatorRecords('/v1/proxy-pools', signal);
}
export function listGatewayTunnels(signal?: AbortSignal) {
  return listOperatorRecords('/v1/tunnels', signal);
}
export function listGatewaySkills(signal?: AbortSignal) {
  return listOperatorRecords('/v1/skills', signal);
}

/**
 * An outbound MCP server as `GET /v1/mcp/servers` reports it.
 *
 * A header value never crosses the wire; `headerNames` says which are stored so an edit form can say
 * "stored" without receiving the secret back. The connection fields are the last observation, not a claim
 * about right now — `connected` is only true when the gateway actually completed the handshake.
 */
export type GatewayMcpServer = {
  id: string;
  name?: string;
  transport: 'stdio' | 'http';
  enabled: boolean;
  command?: string;
  args: string[];
  cwd?: string;
  url?: string;
  /** The operator's filter. The server's own tool names are `tools`, below. */
  toolPolicy: { allow?: string[]; deny?: string[] };
  timeoutMs: number;
  headerNames: string[];
  envNames: string[];
  connected?: boolean;
  toolCount?: number;
  /** The tool names the server actually reported, as the last observation. */
  tools?: string[];
  lastError?: string;
  lastCheckedAt?: string;
  latencyMs?: number;
  createdAt?: string;
  updatedAt?: string;
};

export type GatewayMcpServerInput = {
  name?: string;
  transport: 'stdio' | 'http';
  enabled?: boolean;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
  url?: string;
  /** Absent keeps stored headers; `{}` clears them. The values are never read back. */
  headers?: Record<string, string>;
  tools?: { allow?: string[]; deny?: string[] };
  timeoutMs?: number;
};

export type GatewayMcpTest = {
  id: string;
  ok: boolean;
  latencyMs: number;
  tools: { name: string; description?: string }[];
  error?: string;
};

export function listGatewayMcpServers(signal?: AbortSignal) {
  return requestJson<{ enabled: boolean; data: GatewayMcpServer[] }>('/v1/mcp/servers', { signal });
}

export function saveGatewayMcpServer(id: string, input: GatewayMcpServerInput, signal?: AbortSignal) {
  return requestJson<GatewayMcpServer>(`/v1/mcp/servers/${encodeURIComponent(id)}`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ...input, id }),
    signal,
  });
}

export function removeGatewayMcpServer(id: string, signal?: AbortSignal) {
  return requestJson<{ id: string; deleted: boolean }>(`/v1/mcp/servers/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    signal,
  });
}

export function testGatewayMcpServer(id: string, signal?: AbortSignal) {
  return requestJson<GatewayMcpTest>(`/v1/mcp/servers/${encodeURIComponent(id)}/test`, { method: 'POST', signal });
}

/** One registered format pair, as published by `GET /v1/translators`. No translate function crosses the wire. */
export type GatewayTranslationPair = { source: string; target: string };

/**
 * The gateway's read-only format inventory. A consumer can ask what is translated, but this route has
 * no translate/send/save surface: nothing here can transform a message or write a configuration file.
 */
export function getGatewayTranslators(
  signal?: AbortSignal,
): Promise<{ object: 'list'; data: GatewayTranslationPair[] }> {
  return requestJson<{ object: 'list'; data: GatewayTranslationPair[] }>('/v1/translators', { signal });
}

export type GatewayPromptVersion = { version: number; content: string; variables: string[]; createdAt: string };
export type GatewayPrompt = {
  id: string;
  name: string;
  description: string;
  versions: GatewayPromptVersion[];
  activeVersion: number;
  createdAt: string;
  updatedAt: string;
};

export function listGatewayPrompts(signal?: AbortSignal) {
  return requestJson<{ available: boolean; prompts?: GatewayPrompt[]; reason?: string }>('/v1/prompts', { signal });
}

export function saveGatewayPrompt(
  input: { id: string; name?: string; description?: string; content: string },
  signal?: AbortSignal,
) {
  return requestJson<{ prompt: GatewayPrompt }>('/v1/prompts', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
    signal,
  }).then((body) => body.prompt);
}

export function activateGatewayPrompt(id: string, version: number, signal?: AbortSignal) {
  return requestJson<{ prompt: GatewayPrompt }>(`/v1/prompts/${encodeURIComponent(id)}/activate`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ version }),
    signal,
  }).then((body) => body.prompt);
}

export function renderGatewayPrompt(id: string, values: Record<string, string>, signal?: AbortSignal) {
  return requestJson<{ id: string; version: number; content: string }>(`/v1/prompts/${encodeURIComponent(id)}/render`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ values }),
    signal,
  });
}

export function removeGatewayPrompt(id: string, signal?: AbortSignal) {
  return requestJson<{ deleted: true; id: string }>(`/v1/prompts/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    signal,
  });
}
