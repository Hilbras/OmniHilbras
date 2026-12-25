import type { ChatCompletionRequest } from '@omnihilbras/contract';
import type { CredentialVault } from '@omnihilbras/core';
import type { Database } from '@omnihilbras/state';
import { qualify } from './completion.ts';
import { HttpSession, type Session, StdioSession } from './sessions.ts';
import {
  FAILURE_COOLDOWN_MS,
  McpError,
  type McpRow,
  type McpSpec,
  type McpTool,
  type McpToolDef,
  parseConfig,
  SURFACE_TTL_MS,
  signature,
} from './types.ts';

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
