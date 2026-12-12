import type { McpServer, McpServerInput } from '@omnihilbras/contract';
import type { Database } from '@omnihilbras/state';
import { newId, nowIso } from './ids.ts';

interface McpRow {
  id: string;
  name: string;
  transport: string;
  config: string;
  enabled: number;
  created_at: string;
}

function toMcpServer(row: McpRow): McpServer {
  return {
    id: row.id,
    name: row.name,
    transport: row.transport as McpServer['transport'],
    config: JSON.parse(row.config) as Record<string, unknown>,
    enabled: row.enabled === 1,
    createdAt: row.created_at,
  };
}

export function createMcpServer(db: Database, input: McpServerInput): McpServer {
  const id = newId('mcp');
  const createdAt = nowIso();
  const enabled = input.enabled !== false;
  db.prepare(
    'INSERT INTO mcp_servers (id, name, transport, config, enabled, created_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(id, input.name, input.transport, JSON.stringify(input.config), enabled ? 1 : 0, createdAt);
  return { id, name: input.name, transport: input.transport, config: input.config, enabled, createdAt };
}

export function listMcpServers(db: Database): McpServer[] {
  const rows = db.prepare('SELECT * FROM mcp_servers ORDER BY name ASC').all() as unknown as McpRow[];
  return rows.map(toMcpServer);
}

export function setMcpServerEnabled(db: Database, id: string, enabled: boolean): boolean {
  const result = db.prepare('UPDATE mcp_servers SET enabled = ? WHERE id = ?').run(enabled ? 1 : 0, id);
  return Number(result.changes) > 0;
}

export function deleteMcpServer(db: Database, id: string): boolean {
  const result = db.prepare('DELETE FROM mcp_servers WHERE id = ?').run(id);
  return Number(result.changes) > 0;
}
