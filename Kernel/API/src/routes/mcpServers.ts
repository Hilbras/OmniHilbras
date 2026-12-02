/**
 * The operator's MCP server registry.
 *
 * These routes manage *configuration only*: a server record, its policy, and a real connection test. The tools
 * themselves reach a provider through the inference path (`mcp-registry.ts` + `service.ts`), not through this route,
 * so a key that can edit this registry cannot ask the gateway to run an arbitrary tool — and a key that cannot edit it
 * cannot add a command to the gateway's process table.
 *
 * A header value is a credential for a remote server. It is accepted on write and **never returned**: the public
 * projection reports header names, and the inference path reads values from the store. `PUT` with `headers` absent
 * keeps the stored values, which is what lets an edit form change a timeout without re-entering a token it cannot see.
 */

import type { RouteContext } from './route-context.js';
import { invalidRequest, isRecord, readJsonBody, sendJson } from '../core/http.js';
import { ProviderError } from '../core/provider-error.js';
import { publicMcpServer, MCP_SERVER_ID_PATTERN } from '../core/mcp-servers.js';
import type { McpTestResult } from '../core/mcp-registry.js';

const SERVERS_PATH = '/v1/mcp/servers';
const SERVER_PREFIX = '/v1/mcp/servers/';
const ID_PATTERN = MCP_SERVER_ID_PATTERN;

function registry(ctx: RouteContext) {
  const value = ctx.service.mcpRegistry;
  if (!value) {
    throw new ProviderError('NOT_SUPPORTED', 'This gateway was not configured with an MCP registry.', {
      publicMessage: 'MCP servers are not available in this gateway build.',
    });
  }
  return value;
}

/** `/v1/mcp/servers/<id>` has exactly one segment after the prefix; anything more is an action path. */
function singleId(pathname: string): string | undefined {
  const remainder = pathname.slice(SERVER_PREFIX.length);
  if (!remainder || remainder.includes('/')) return undefined;
  return decodeURIComponent(remainder);
}

function requiredId(ctx: RouteContext): string {
  const id = singleId(ctx.url.pathname);
  if (id === undefined || !ID_PATTERN.test(id)) throw invalidRequest('A server id must match ^[a-z][a-z0-9-]{0,19}$.');
  return id;
}

/** The body for a save. `id` in the body must agree with the path; a mismatch is a client bug, not a rename. */
function saveBody(ctx: RouteContext, body: unknown, id: string) {
  if (!isRecord(body)) throw invalidRequest('The request body must be a JSON object.');
  if (body.id !== undefined && body.id !== id) throw invalidRequest('The body id must match the path id.');
  const input = { ...body, id } as Record<string, unknown>;
  // Reject an obviously malformed field here so the response is 400 rather than the store's generic message.
  if (input.transport !== undefined && input.transport !== 'stdio' && input.transport !== 'http') {
    throw invalidRequest('transport must be "stdio" or "http".');
  }
  return input;
}

async function publicList(ctx: RouteContext) {
  const mcp = registry(ctx);
  const [servers, statuses] = await Promise.all([mcp.store.list(), mcp.status()]);
  const byId = new Map(statuses.map((status) => [status.id, status]));
  return {
    object: 'list' as const,
    data: servers.map((server) => {
      const status = byId.get(server.id);
      return {
        ...publicMcpServer(server),
        ...(status ? {
          connected: status.connected,
          toolCount: status.toolCount,
          ...(status.tools ? { tools: status.tools } : {}),
          ...(status.lastError ? { lastError: status.lastError } : {}),
          ...(status.lastCheckedAt ? { lastCheckedAt: status.lastCheckedAt } : {}),
          ...(status.latencyMs === undefined ? {} : { latencyMs: status.latencyMs }),
        } : {}),
      };
    }),
    enabled: mcp.enabled,
  };
}

export async function handleMcpServersRoute(ctx: RouteContext): Promise<boolean> {
  const { request, response, url, origin } = ctx;
  if (url.pathname !== SERVERS_PATH && !url.pathname.startsWith(SERVER_PREFIX)) return false;
  // `/v1/mcp/servers/:id/test` belongs to the test handler, so this one must not read `id/test` as an id.
  if (url.pathname.startsWith(SERVER_PREFIX) && singleId(url.pathname) === undefined) return false;

  const isCollection = url.pathname === SERVERS_PATH;

  if (isCollection) {
    if (request.method !== 'GET') {
      response.setHeader('allow', 'GET');
      sendJson(response, 405, { error: { code: 'METHOD_NOT_ALLOWED', message: 'Use GET /v1/mcp/servers, or PUT /v1/mcp/servers/:id.' } }, origin);
      return true;
    }
    sendJson(response, 200, await publicList(ctx), origin);
    return true;
  }

  const id = requiredId(ctx);
  const mcp = registry(ctx);

  if (request.method === 'GET') {
    const server = await mcp.store.get(id);
    if (!server) throw new ProviderError('NOT_FOUND', `MCP server "${id}" is not registered.`, { publicMessage: `MCP server "${id}" is not registered.` });
    const status = (await mcp.status()).find((entry) => entry.id === id);
    sendJson(response, 200, {
      object: 'mcp.server',
      ...publicMcpServer(server),
      ...(status ? {
        connected: status.connected,
        toolCount: status.toolCount,
        ...(status.tools ? { tools: status.tools } : {}),
        ...(status.lastError ? { lastError: status.lastError } : {}),
        ...(status.lastCheckedAt ? { lastCheckedAt: status.lastCheckedAt } : {}),
        ...(status.latencyMs === undefined ? {} : { latencyMs: status.latencyMs }),
      } : {}),
    }, origin);
    return true;
  }

  if (request.method === 'PUT' || request.method === 'POST') {
    const body = saveBody(ctx, await readJsonBody(request, ctx.options.maxBodyBytes ?? 1_000_000), id);
    let server;
    try {
      server = await mcp.store.save(body as Parameters<typeof mcp.store.save>[0]);
    } catch (error) {
      throw invalidRequest(error instanceof Error ? error.message : 'The server record is not valid.');
    }
    await mcp.invalidate(id);
    sendJson(response, 201, { object: 'mcp.server', ...publicMcpServer(server) }, origin);
    return true;
  }

  if (request.method === 'DELETE') {
    const removed = await mcp.store.remove(id);
    if (!removed) throw new ProviderError('NOT_FOUND', `MCP server "${id}" is not registered.`, { publicMessage: `MCP server "${id}" is not registered.` });
    await mcp.invalidate(id);
    sendJson(response, 200, { object: 'mcp.server', id, deleted: true }, origin);
    return true;
  }

  response.setHeader('allow', 'GET, PUT, POST, DELETE');
  sendJson(response, 405, { error: { code: 'METHOD_NOT_ALLOWED', message: 'Use GET, PUT, POST or DELETE.' } }, origin);
  return true;
}

/** `/v1/mcp/servers/:id/test` is served here too, so one module owns every path under the collection. */
export async function handleMcpServerTestRoute(ctx: RouteContext): Promise<boolean> {
  const { request, response, url, origin } = ctx;
  if (!url.pathname.startsWith(SERVER_PREFIX)) return false;
  const segments = url.pathname.slice(SERVER_PREFIX.length).split('/');
  if (segments.length !== 2 || segments[1] !== 'test') return false;
  const id = decodeURIComponent(segments[0] ?? '');
  if (!ID_PATTERN.test(id)) throw invalidRequest('A server id must match ^[a-z][a-z0-9-]{0,19}$.');
  if (request.method !== 'POST') {
    response.setHeader('allow', 'POST');
    sendJson(response, 405, { error: { code: 'METHOD_NOT_ALLOWED', message: 'An MCP connection test is POST.' } }, origin);
    return true;
  }
  const mcp = registry(ctx);
  const result: McpTestResult = await mcp.test(id);
  // A failed measurement is a successful request: the answer is `ok: false` with the server's own error,
  // so a dashboard can show it without treating a transport failure as an HTTP failure.
  sendJson(response, 200, { object: 'mcp.test', id, ...result }, origin);
  return true;
}
