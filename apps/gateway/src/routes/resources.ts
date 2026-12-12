import type { OpenAPIHono } from '@hono/zod-openapi';
import { guardrailInputSchema, mcpServerInputSchema } from '@omnihilbras/contract';
import {
  activatePrompt,
  createGuardrail,
  createMcpServer,
  createPrompt,
  deleteGuardrail,
  deleteMcpServer,
  deletePrompt,
  listGuardrails,
  listPrompts,
  setGuardrailEnabled,
  setMcpServerEnabled,
} from '@omnihilbras/core';
import type { Database } from '@omnihilbras/state';
import { z } from 'zod';
import type { AppEnv } from '../context.ts';
import { fail, readJson } from '../http.ts';
import type { McpRuntime } from '../mcp.ts';

const patchSchema = z.object({ enabled: z.boolean() });

type PromptRow = {
  id: string;
  name: string;
  body: string;
  version: number;
  active: number;
  updated_at: string;
};

function variablesOf(body: string): string[] {
  return [...new Set([...body.matchAll(/\{\{\s*([\w.-]+)\s*\}\}/g)].map((match) => match[1] ?? ''))].filter(Boolean);
}

/**
 * The v4 prompt page groups one card per name and lists every saved version under it. v5 stores one
 * row per version, so the projection groups them; nothing is copied or cached.
 */
function v4Prompts(rows: PromptRow[]): Array<Record<string, unknown>> {
  const byName = new Map<string, PromptRow[]>();
  for (const row of rows) byName.set(row.name, [...(byName.get(row.name) ?? []), row]);
  return [...byName.entries()].map(([name, versions]) => {
    const ordered = [...versions].sort((left, right) => right.version - left.version);
    const active = versions.find((row) => row.active === 1) ?? ordered[0];
    return {
      id: active?.id ?? ordered[0]?.id ?? name,
      name,
      description: '',
      versions: ordered.map((row) => ({
        version: row.version,
        content: row.body,
        variables: variablesOf(row.body),
        createdAt: row.updated_at,
      })),
      activeVersion: active?.version ?? 0,
      createdAt: ordered[ordered.length - 1]?.updated_at ?? '',
      updatedAt: ordered[0]?.updated_at ?? '',
    };
  });
}

export function registerPromptRoutes(app: OpenAPIHono<AppEnv>, db: Database): void {
  app.get('/v1/prompts', (c) => {
    const rows = listPrompts(db);
    return c.json({
      object: 'list' as const,
      data: rows,
      available: true,
      prompts: v4Prompts(rows as unknown as PromptRow[]),
    });
  });

  const v4PromptInput = z.object({
    id: z.string().optional(),
    name: z.string().optional(),
    description: z.string().optional(),
    content: z.string().optional(),
    body: z.string().optional(),
    activate: z.boolean().optional(),
  });

  app.post('/v1/prompts', async (c) => {
    const parsed = await readJson(c, v4PromptInput);
    if (!parsed.ok) return parsed.response;
    const name = parsed.value.name ?? parsed.value.id;
    const body = parsed.value.content ?? parsed.value.body;
    if (!name || body === undefined) return fail(c, 'INVALID_REQUEST', 'A prompt name and content are required.');
    const created = createPrompt(db, { name, body, ...(parsed.value.activate === false ? {} : { activate: true }) });
    const rows = listPrompts(db) as unknown as PromptRow[];
    const prompt = v4Prompts(rows).find((item) => item.name === name);
    return c.json({ ...created, prompt }, 201);
  });

  app.post('/v1/prompts/:id/activate', async (c) => {
    const row = db.prepare('SELECT * FROM prompts WHERE id = ?').get(c.req.param('id')) as unknown as
      | PromptRow
      | undefined;
    if (!row) return fail(c, 'NOT_FOUND', 'Prompt not found.');
    let version: number | undefined;
    try {
      const body = (await c.req.json()) as { version?: unknown };
      if (typeof body.version === 'number') version = body.version;
    } catch {
      // v5 activates by id with no body; v4 names a version. Both are accepted.
    }
    let target = row;
    if (version !== undefined) {
      const found = db
        .prepare('SELECT * FROM prompts WHERE name = ? AND version = ?')
        .get(row.name, version) as unknown as PromptRow | undefined;
      if (!found) return fail(c, 'NOT_FOUND', 'Prompt version not found.');
      target = found;
    }
    activatePrompt(db, target.id);
    const rows = listPrompts(db) as unknown as PromptRow[];
    const prompt = v4Prompts(rows).find((item) => item.name === row.name);
    return c.json({ ok: true, prompt });
  });

  app.post('/v1/prompts/:id/render', async (c) => {
    const row = db.prepare('SELECT * FROM prompts WHERE id = ?').get(c.req.param('id')) as unknown as
      | PromptRow
      | undefined;
    if (!row) return fail(c, 'NOT_FOUND', 'Prompt not found.');
    let values: Record<string, string> = {};
    try {
      const body = (await c.req.json()) as { values?: unknown };
      if (typeof body.values === 'object' && body.values !== null) values = body.values as Record<string, string>;
    } catch {
      // An empty render is legal: it leaves the placeholders in place.
    }
    const content = row.body.replace(/\{\{\s*([\w.-]+)\s*\}\}/g, (match, key: string) =>
      Object.hasOwn(values, key) ? String(values[key]) : match,
    );
    return c.json({ id: row.id, version: row.version, content });
  });

  app.delete('/v1/prompts/:id', (c) => {
    if (!deletePrompt(db, c.req.param('id'))) return fail(c, 'NOT_FOUND', 'Prompt not found.');
    return c.body(null, 204);
  });
}

type McpRow = {
  id: string;
  name: string;
  transport: string;
  config: string;
  enabled: number;
  created_at: string;
};

function v4McpServer(row: McpRow): Record<string, unknown> {
  let config: Record<string, unknown> = {};
  try {
    config = JSON.parse(row.config) as Record<string, unknown>;
  } catch {
    config = {};
  }
  const headers = (config.headers ?? {}) as Record<string, string>;
  const env = (config.env ?? {}) as Record<string, string>;
  const observed = Array.isArray(config.tools_observed)
    ? (config.tools_observed as Array<{ name: string; description?: string }>)
    : undefined;
  const lastError = typeof config.last_error === 'string' ? config.last_error : undefined;
  return {
    id: row.id,
    name: row.name,
    transport: row.transport,
    enabled: row.enabled === 1,
    ...(typeof config.command === 'string' ? { command: config.command } : {}),
    args: Array.isArray(config.args) ? config.args : [],
    ...(typeof config.cwd === 'string' ? { cwd: config.cwd } : {}),
    ...(typeof config.url === 'string' ? { url: config.url } : {}),
    toolPolicy: (config.tools ?? {}) as Record<string, unknown>,
    timeoutMs: typeof config.timeoutMs === 'number' ? config.timeoutMs : 30_000,
    headerNames: Object.keys(headers),
    envNames: Object.keys(env),
    // A successful handshake is what "connected" means here; the badge lists the observed tool names.
    connected: observed !== undefined && !lastError,
    ...(observed ? { tools: observed.map((tool) => tool.name), toolCount: observed.length } : {}),
    ...(typeof config.last_tested_at === 'string' ? { lastCheckedAt: config.last_tested_at } : {}),
    ...(lastError ? { lastError } : {}),
    createdAt: row.created_at,
    updatedAt: row.created_at,
  };
}

const mcpPutSchema = z.object({
  id: z.string().optional(),
  name: z.string().optional(),
  transport: z.enum(['stdio', 'http']).optional(),
  enabled: z.boolean().optional(),
  command: z.string().optional(),
  args: z.array(z.string()).optional(),
  env: z.record(z.string(), z.string()).optional(),
  cwd: z.string().optional(),
  url: z.string().optional(),
  headers: z.record(z.string(), z.string()).optional(),
  tools: z.object({ allow: z.array(z.string()).optional(), deny: z.array(z.string()).optional() }).optional(),
  timeoutMs: z.number().int().positive().optional(),
});

export function registerMcpRoutes(app: OpenAPIHono<AppEnv>, db: Database, mcp?: McpRuntime): void {
  app.get('/v1/mcp/servers', (c) => {
    const rows = db.prepare('SELECT * FROM mcp_servers ORDER BY name ASC').all() as unknown as McpRow[];
    return c.json({
      object: 'list' as const,
      data: rows.map(v4McpServer),
      enabled: true,
    });
  });

  app.post('/v1/mcp/servers', async (c) => {
    const parsed = await readJson(c, mcpServerInputSchema);
    if (!parsed.ok) return parsed.response;
    return c.json(createMcpServer(db, parsed.value), 201);
  });

  /** The v4 editor's Save: upsert by the id the operator already has. */
  app.put('/v1/mcp/servers/:id', async (c) => {
    const parsed = await readJson(c, mcpPutSchema);
    if (!parsed.ok) return parsed.response;
    const id = c.req.param('id');
    const existing = db.prepare('SELECT * FROM mcp_servers WHERE id = ?').get(id) as unknown as McpRow | undefined;
    const input = parsed.value;
    let config: Record<string, unknown> = {};
    if (existing) {
      try {
        config = JSON.parse(existing.config) as Record<string, unknown>;
      } catch {
        config = {};
      }
    }
    for (const key of ['command', 'args', 'env', 'cwd', 'url', 'tools', 'timeoutMs'] as const) {
      if (input[key] !== undefined) config[key] = input[key];
    }
    if (input.headers !== undefined) config.headers = input.headers;
    const name = input.name ?? existing?.name ?? id;
    const transport = input.transport ?? (existing?.transport as 'stdio' | 'http' | undefined) ?? 'stdio';
    const enabled = input.enabled === undefined ? (existing?.enabled ?? 1) : input.enabled ? 1 : 0;
    if (existing) {
      db.prepare('UPDATE mcp_servers SET name = ?, transport = ?, config = ?, enabled = ? WHERE id = ?').run(
        name,
        transport,
        JSON.stringify(config),
        enabled,
        id,
      );
    } else {
      db.prepare(
        'INSERT INTO mcp_servers (id, name, transport, config, enabled, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      ).run(id, name, transport, JSON.stringify(config), enabled, new Date().toISOString());
    }
    const saved = db.prepare('SELECT * FROM mcp_servers WHERE id = ?').get(id) as unknown as McpRow;
    return c.json(v4McpServer(saved));
  });

  /**
   * The v4 page's Test button.
   *
   * v5 has no outbound MCP client yet, so this reports that plainly instead of a green check that
   * proves nothing. The page prints the error beside the row.
   */
  app.post('/v1/mcp/servers/:id/test', async (c) => {
    const row = db.prepare('SELECT * FROM mcp_servers WHERE id = ?').get(c.req.param('id')) as unknown as
      | McpRow
      | undefined;
    if (!row) return fail(c, 'NOT_FOUND', 'MCP server not found.');
    if (!mcp) return fail(c, 'SERVICE_UNAVAILABLE', 'The MCP runtime is not configured.');
    const result = await mcp.test(row.id);
    let config: Record<string, unknown> = {};
    try {
      config = JSON.parse(row.config) as Record<string, unknown>;
    } catch {
      config = {};
    }
    config.last_tested_at = new Date().toISOString();
    if (result.ok) {
      config.tools_observed = result.tools;
      delete config.last_error;
    } else {
      config.last_error = result.error ?? 'The MCP handshake failed.';
    }
    db.prepare('UPDATE mcp_servers SET config = ? WHERE id = ?').run(JSON.stringify(config), row.id);
    return c.json({ id: row.id, ...result });
  });

  app.patch('/v1/mcp/servers/:id', async (c) => {
    const parsed = await readJson(c, patchSchema);
    if (!parsed.ok) return parsed.response;
    if (!setMcpServerEnabled(db, c.req.param('id'), parsed.value.enabled)) {
      return fail(c, 'NOT_FOUND', 'MCP server not found.');
    }
    return c.json({ ok: true });
  });

  app.delete('/v1/mcp/servers/:id', (c) => {
    if (!deleteMcpServer(db, c.req.param('id'))) return fail(c, 'NOT_FOUND', 'MCP server not found.');
    return c.body(null, 204);
  });
}

export function registerGuardrailRoutes(app: OpenAPIHono<AppEnv>, db: Database): void {
  app.get('/v1/guardrails', (c) => c.json({ object: 'list' as const, data: listGuardrails(db) }));

  app.post('/v1/guardrails', async (c) => {
    const parsed = await readJson(c, guardrailInputSchema);
    if (!parsed.ok) return parsed.response;
    return c.json(createGuardrail(db, parsed.value), 201);
  });

  app.patch('/v1/guardrails/:id', async (c) => {
    const parsed = await readJson(c, patchSchema);
    if (!parsed.ok) return parsed.response;
    if (!setGuardrailEnabled(db, c.req.param('id'), parsed.value.enabled)) {
      return fail(c, 'NOT_FOUND', 'Guardrail not found.');
    }
    return c.json({ ok: true });
  });

  app.delete('/v1/guardrails/:id', (c) => {
    if (!deleteGuardrail(db, c.req.param('id'))) return fail(c, 'NOT_FOUND', 'Guardrail not found.');
    return c.body(null, 204);
  });
}

export function registerResourceRoutes(app: OpenAPIHono<AppEnv>, db: Database, mcp?: McpRuntime): void {
  registerPromptRoutes(app, db);
  registerMcpRoutes(app, db, mcp);
  registerGuardrailRoutes(app, db);
}
