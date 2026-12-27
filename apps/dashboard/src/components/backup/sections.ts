import type { BackupSection } from '../../lib/gateway/backup';

export interface BackupSectionMeta {
  key: BackupSection;
  label: string;
  detail: string;
  /** High-volume history: a selective export usually leaves these out. */
  history?: boolean;
}

/** Every section a backup can carry, in the order the picker and previews show them. */
export const BACKUP_SECTION_META: readonly BackupSectionMeta[] = [
  {
    key: 'connections',
    label: 'Connections and credentials',
    detail: 'Provider accounts and their API keys or sign-in tokens, opened inside the envelope.',
  },
  {
    key: 'apiKeys',
    label: 'API keys',
    detail: 'Key hashes, roles, allowlists, limits and budgets. Hashes only — a key cannot be shown again.',
  },
  {
    key: 'settings',
    label: 'Settings',
    detail: 'Token saver, skills, virtual models, routing policies, API-key enforcement.',
  },
  {
    key: 'operatorRecords',
    label: 'Operator stores',
    detail: 'Proxy pools, tunnels and MITM profiles.',
  },
  { key: 'prompts', label: 'Prompts', detail: 'Prompt versions and the active flag.' },
  { key: 'mcpServers', label: 'MCP servers', detail: 'Server definitions, including env and headers.' },
  { key: 'usage', label: 'Usage rows', detail: 'Request history and token counts.', history: true },
  { key: 'spend_entries', label: 'Spend entries', detail: 'Per-request cost ledger.', history: true },
  { key: 'budgets', label: 'Budgets', detail: 'Spend budgets per scope and window.' },
  { key: 'guardrails', label: 'Guardrails', detail: 'Guardrail definitions.' },
  { key: 'webhooks', label: 'Webhooks', detail: 'Webhook endpoints and events.' },
  { key: 'batches', label: 'Batches', detail: 'Batch jobs.' },
  { key: 'cache_entries', label: 'Cache rows', detail: 'Response cache.', history: true },
];

export const BACKUP_SECTION_KEYS: readonly BackupSection[] = BACKUP_SECTION_META.map((entry) => entry.key);

/** Presets: everything, the portable core without history, or nothing until the user picks. */
export const SECTION_PRESETS: Record<'all' | 'core' | 'none', BackupSection[]> = {
  all: [...BACKUP_SECTION_KEYS],
  core: BACKUP_SECTION_KEYS.filter((key) => !BACKUP_SECTION_META.find((entry) => entry.key === key)?.history),
  none: [],
};

export function sectionMeta(key: string): BackupSectionMeta | undefined {
  return BACKUP_SECTION_META.find((entry) => entry.key === key);
}

export function presetOf(selected: readonly BackupSection[]): 'all' | 'core' | 'none' | 'custom' {
  const same = (expected: readonly BackupSection[]) =>
    expected.length === selected.length && expected.every((key) => selected.includes(key));
  if (same(SECTION_PRESETS.all)) return 'all';
  if (same(SECTION_PRESETS.core)) return 'core';
  if (selected.length === 0) return 'none';
  return 'custom';
}
