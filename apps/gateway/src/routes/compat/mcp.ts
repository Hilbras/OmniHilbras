import { connectionModelIds, listConnections } from '@omnihilbras/core';
import { VERSION } from '../../config.ts';
import { v4Connection, v4Usage } from '../../v4.ts';
import { readSkills } from './skills.ts';
import type { CompatDeps, Loose } from './types.ts';

/** Inbound MCP server: read-only gateway knowledge over Streamable HTTP. */
export function registerInboundMcpRoutes({ app, db, registry }: CompatDeps): void {
  // ── Inbound MCP server ──────────────────────────────────────────────────────
  /*
   * A Streamable HTTP MCP endpoint any connected coding agent can add as one server. It exposes the
   * gateway's own operating knowledge (skills, providers, connections, usage) so an agent does not
   * have to scrape the dashboard or guess at a provider failure. No request mutation tools are here:
   * an MCP client must not be able to spend, delete or re-key an account from tool output alone.
   */
  const mcpTools = [
    {
      name: 'skills_list',
      description: 'List the gateway built-in and operator skills (id, name, description, enabled).',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    },
    {
      name: 'skills_get',
      description: 'Read one gateway skill by id, including its operating instructions.',
      inputSchema: {
        type: 'object',
        properties: { id: { type: 'string', description: 'Skill id, for example gateway/usage-audit' } },
        required: ['id'],
        additionalProperties: false,
      },
    },
    {
      name: 'gateway_models',
      description: 'List the provider manifests and their model ids, optionally filtered by provider id.',
      inputSchema: {
        type: 'object',
        properties: { provider: { type: 'string' } },
        additionalProperties: false,
      },
    },
    {
      name: 'gateway_connections',
      description: 'List saved provider accounts with their health, credential state and model count.',
      inputSchema: {
        type: 'object',
        properties: { provider: { type: 'string' } },
        additionalProperties: false,
      },
    },
    {
      name: 'gateway_usage',
      description: 'Read usage totals and cost for a period: today, 24h, 7d, 30d, 60d or all.',
      inputSchema: {
        type: 'object',
        properties: { period: { type: 'string' } },
        additionalProperties: false,
      },
    },
  ] as const;

  function mcpText(value: unknown): { content: Array<{ type: 'text'; text: string }>; isError?: boolean } {
    return { content: [{ type: 'text', text: JSON.stringify(value, null, 2) }] };
  }

  app.post('/v1/mcp', async (c) => {
    let request: Loose;
    try {
      request = (await c.req.json()) as Loose;
    } catch {
      return c.json({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }, 400);
    }
    const id = request.id ?? null;
    const method = typeof request.method === 'string' ? request.method : '';
    const reply = (result: unknown) => c.json({ jsonrpc: '2.0', id, result });
    if (method === 'initialize') {
      return reply({
        protocolVersion: '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: 'omnihilbras-gateway', version: VERSION },
      });
    }
    if (method.startsWith('notifications/')) return c.body(null, 202);
    if (method === 'ping') return reply({});
    if (method === 'tools/list') return reply({ tools: mcpTools });
    if (method === 'tools/call') {
      const params = request.params && typeof request.params === 'object' ? (request.params as Loose) : {};
      const name = typeof params.name === 'string' ? params.name : '';
      const args = params.arguments && typeof params.arguments === 'object' ? (params.arguments as Loose) : {};
      try {
        if (name === 'skills_list') {
          return reply(
            mcpText(
              readSkills(db).map((skill) => ({
                id: skill.id,
                name: skill.name,
                description: skill.description,
                enabled: skill.enabled,
                builtin: skill.builtin === true,
              })),
            ),
          );
        }
        if (name === 'skills_get') {
          const skill = readSkills(db).find((item) => item.id === args.id);
          if (!skill || skill.enabled === false) {
            return reply({
              content: [{ type: 'text', text: `No enabled skill "${String(args.id ?? '')}".` }],
              isError: true,
            });
          }
          return reply(
            mcpText({ id: skill.id, name: skill.name, description: skill.description, content: skill.content }),
          );
        }
        if (name === 'gateway_models') {
          const filter = typeof args.provider === 'string' ? args.provider : '';
          const data = (registry?.list() ?? [])
            .filter((manifest) => !filter || manifest.id === filter)
            .map((manifest) => ({
              id: manifest.id,
              name: manifest.name,
              group: manifest.group,
              wire: manifest.wire ?? 'openai-compatible',
              models: manifest.models.map((model) => model.id),
            }));
          return reply(mcpText(data));
        }
        if (name === 'gateway_connections') {
          const filter = typeof args.provider === 'string' ? args.provider : '';
          const data = listConnections(db)
            .filter((connection) => !filter || connection.providerId === filter)
            .map((connection) => ({
              id: connection.id,
              providerId: connection.providerId,
              label: connection.label,
              enabled: connection.enabled,
              credentialState: v4Connection(db, connection).credentialState,
              models: connectionModelIds(connection).length,
            }));
          return reply(mcpText(data));
        }
        if (name === 'gateway_usage') {
          const period = typeof args.period === 'string' ? args.period : '7d';
          const usage = v4Usage(db, { period, limit: 1 });
          return reply(mcpText({ period, totals: usage.totals, cost: usage.cost }));
        }
        return reply({ content: [{ type: 'text', text: `Unknown tool "${name}".` }], isError: true });
      } catch (error) {
        return reply({
          content: [{ type: 'text', text: error instanceof Error ? error.message : 'Tool failed.' }],
          isError: true,
        });
      }
    }
    return c.json({ jsonrpc: '2.0', id, error: { code: -32601, message: `Unsupported method "${method}".` } }, 404);
  });

  // Streamable HTTP clients may probe GET for an SSE stream; this server is request/response only.
  app.get('/v1/mcp', (c) => c.body(null, 405));
}
