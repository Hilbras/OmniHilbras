import type { CredentialVault } from '@omnihilbras/core';
import type { Database } from '@omnihilbras/state';
import { mergeConnections } from './backup-merge/connections.ts';
import { mergeApiKeys, mergeMcpServers, mergePrompts, mergeSettings } from './backup-merge/records.ts';
import { mergeMirroredTables } from './backup-merge/tables.ts';
import {
  type BackupMergeReport,
  isRecord,
  type Loose,
  type MergeObserver,
  type MergeOptions,
  type MergeStat,
} from './backup-merge/types.ts';
import { mergeOperatorRecords } from './operator-stores.ts';

export type { BackupMergeReport, MergeOptions, MergeStat } from './backup-merge/types.ts';

/**
 * The merge half of the portable backup.
 *
 * One encrypted file moves a workspace between the browser dashboard, the Windows app, the .deb and
 * the snap. Import never deletes: every destination row survives, and the file only contributes rows
 * the destination does not already have. Within a section the natural identity decides what "already
 * have" means — a connection's provider + account (or provider + endpoint + credential), an API
 * key's hash, a setting's key, a prompt's name + version, an MCP server's name, a usage row's request
 * id. A file can therefore be imported into the same workspace repeatedly, or into a workspace that
 * already has its own data, without losing either side.
 *
 * `options.observer` receives every record outcome, which is what the dry-run preview reads; the
 * merge itself is identical with or without one.
 */
export function mergeBackupPayload(
  db: Database,
  vault: CredentialVault | undefined,
  payload: Loose,
  options: MergeOptions = {},
): BackupMergeReport {
  const observer: MergeObserver | undefined = options.observer;
  const connections = mergeConnections(
    db,
    vault,
    Array.isArray(payload.connections) ? payload.connections : [],
    observer,
  );
  const apiKeys = mergeApiKeys(db, Array.isArray(payload.keys) ? payload.keys : [], { ...options, observer });
  const settings = mergeSettings(db, Array.isArray(payload.settings) ? payload.settings : [], { observer });
  const operatorRecords = mergeOperatorRecords(db, vault, payload.operatorStores, (outcome, identity, name) =>
    observer?.({ section: 'operatorRecords', outcome, identity, ...(name ? { name } : {}) }),
  );
  const prompts = mergePrompts(db, Array.isArray(payload.prompts) ? payload.prompts : [], { observer });
  const mcpServers = mergeMcpServers(
    db,
    Array.isArray(payload.mcpServers) ? payload.mcpServers : [],
    { ...options, observer },
    vault,
  );
  const tables: Record<string, MergeStat> = {};
  mergeMirroredTables(db, isRecord(payload.tables) ? payload.tables : {}, tables, observer);

  const report: BackupMergeReport = {
    connections,
    apiKeys,
    settings,
    operatorRecords,
    prompts,
    mcpServers,
    tables,
    applied: 0,
    skipped: 0,
    updated: 0,
  };
  const add = (value: MergeStat): void => {
    report.applied += value.added;
    report.skipped += value.skipped;
    report.updated += value.updated;
  };
  add(connections);
  add(apiKeys);
  add(settings);
  add(prompts);
  add(mcpServers);
  report.applied += operatorRecords.added;
  report.skipped += operatorRecords.skipped;
  for (const value of Object.values(tables)) add(value);
  return report;
}
