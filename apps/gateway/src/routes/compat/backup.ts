import type { Context } from 'hono';
import { sealBackup } from '../../backup/envelope.ts';
import { countsOfPayload } from '../../backup/manifest.ts';
import { collectBackupPayload } from '../../backup/payload.ts';
import { readBackupSchedule, runScheduledBackup, saveBackupSchedule } from '../../backup/schedule.ts';
import type { BackupSection } from '../../backup/sections.ts';
import { normalizeSections, pickPayloadSections } from '../../backup/sections.ts';
import { mergeBackupPayload } from '../../backup-merge.ts';
import type { AppEnv } from '../../context.ts';
import { splitCustomProviders } from '../../custom-providers.ts';
import { fail, requireOwner } from '../../http.ts';
import { openForPreview, previewView } from './backup-view.ts';
import { type CompatDeps, type Loose, readBody } from './types.ts';

/**
 * Portable backup routes.
 *
 * Export seals every section (or the chosen ones) inside an AES-256-GCM envelope; verify opens a
 * file without writing and returns its counts, warnings and optional dry-run diff; import merges
 * without deleting; schedule stores a local folder, interval and vault-sealed passphrase that the
 * gateway's BackupScheduler runs on its own; run-now performs one immediate scheduled backup.
 */
export function registerBackupRoutes({ app, db, vault, registry, config, onChanged, dataDir }: CompatDeps): void {
  const source = { db, vault, version: config.version, ...(dataDir === undefined ? {} : { dataDir }) };

  // ── Export ────────────────────────────────────────────────────────────────
  app.post('/v1/backup/export', async (c) => {
    const denied = requireOwner(c);
    if (denied) return denied;
    const parsed = await readBody(c);
    if (!parsed.ok) return parsed.response;
    if (typeof parsed.value.passphrase !== 'string' || parsed.value.passphrase.length < 12) {
      return fail(c, 'INVALID_REQUEST', 'The passphrase must be at least 12 characters.');
    }
    const selection = normalizeSections(parsed.value.sections);
    if (!selection.ok) return fail(c, 'INVALID_REQUEST', selection.message);
    const { payload, counts, credentialsUnreadable } = collectBackupPayload(source, selection.sections);
    const envelope = sealBackup(parsed.value.passphrase, payload);
    return c.json({
      backup: envelope,
      sections: {
        ...counts,
        // Only non-zero in the export response: a sealed envelope that no longer opens is left as a
        // null credential so the row and the rest of the workspace still travel.
        credentialsUnreadable,
      },
      includedSections: selection.sections,
      manifest: payload.manifest,
      integrity: { checksum: 'ok', formatVersion: Number(payload.version ?? 1), verified: true },
    });
  });

  // ── Preview / verify ─────────────────────────────────────────────────────
  const preview = (c: Context<AppEnv>, body: Loose) => {
    const opened = openForPreview(body.passphrase, body.backup);
    if (!opened.ok) return fail(c, 'INVALID_REQUEST', opened.message);
    const selection = body.sections === undefined ? undefined : normalizeSections(body.sections);
    if (selection && !selection.ok) return fail(c, 'INVALID_REQUEST', selection.message);
    const view = previewView(db, vault, opened.opened, {
      ...(body.trustKeys === true ? { trustKeys: true } : {}),
      ...(body.trustMcp === true ? { trustMcp: true } : {}),
      ...(selection ? { sections: selection.sections } : {}),
      ...(body.diff === true ? { diff: true } : {}),
    });
    if (!view.ok) return fail(c, 'INVALID_REQUEST', view.message);
    return c.json(view.view);
  };

  app.post('/v1/backup/verify', async (c) => {
    const denied = requireOwner(c);
    if (denied) return denied;
    const parsed = await readBody(c);
    if (!parsed.ok) return parsed.response;
    return preview(c, parsed.value);
  });

  /** Dry-run of a known import: what would be added, skipped or refreshed, with nothing written. */
  app.post('/v1/backup/preview', async (c) => {
    const denied = requireOwner(c);
    if (denied) return denied;
    const parsed = await readBody(c);
    if (!parsed.ok) return parsed.response;
    return preview(c, { ...parsed.value, diff: true });
  });

  // ── Import ───────────────────────────────────────────────────────────────
  app.post('/v1/backup/import', async (c) => {
    const denied = requireOwner(c);
    if (denied) return denied;
    const parsed = await readBody(c);
    if (!parsed.ok) return parsed.response;
    const opened = openForPreview(parsed.value.passphrase, parsed.value.backup);
    if (!opened.ok) return fail(c, 'INVALID_REQUEST', opened.message);
    const selection = normalizeSections(parsed.value.sections);
    if (!selection.ok) return fail(c, 'INVALID_REQUEST', selection.message);
    const payload = selection.sections.length
      ? pickPayloadSections(opened.opened.payload, selection.sections)
      : opened.opened.payload;
    /**
     * A backup restores data, not trust. Imported API-key roles are downgraded to viewer and
     * imported MCP servers arrive disabled unless the caller explicitly asks to trust the file;
     * those rows are executable configuration (a command line, a hash whose plaintext the file's
     * author chose).
     */
    const trustKeys = parsed.value.trustKeys === true;
    const trustMcp = parsed.value.trustMcp === true;
    let report: ReturnType<typeof mergeBackupPayload>;
    db.exec('BEGIN IMMEDIATE');
    try {
      // Merge, never replace. Every destination row survives; the file adds only what is missing.
      report = mergeBackupPayload(db, vault, payload, { trustKeys, trustMcp });
      // Imported custom accounts arrive under whatever id the source workspace used; register a
      // manifest for each derived id and split any legacy `openai-compatible` rows by endpoint.
      splitCustomProviders(db, registry);
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
    onChanged?.();
    const counts = countsOfPayload(payload);
    const tableSections = Object.fromEntries(
      Object.entries(report.tables).map(([table, stats]) => [table, stats.added]),
    );
    return c.json({
      mode: 'merge',
      // How the trusted-file decision was applied, so the UI can explain why a restored key reads
      // read-only and a restored MCP server shows as off.
      safety: { importedKeysAreViewers: !trustKeys, importedMcpDisabled: !trustMcp },
      connections: report.connections.added,
      strategies: 0,
      aliases: 0,
      apiKeys: report.apiKeys.added,
      removed: 0,
      source: payload.source ?? null,
      sections: {
        // What this import actually added, section by section. The counts are additions, not the
        // file's total: an account the destination already had is reported as skipped below.
        connections: report.connections.added,
        credentials: counts.credentials ?? 0,
        apiKeys: report.apiKeys.added,
        settings: report.settings.added,
        operatorRecords: report.operatorRecords.added,
        prompts: report.prompts.added,
        mcpServers: report.mcpServers.added,
        ...tableSections,
      },
      carried: {
        connections: counts.connections ?? 0,
        credentials: counts.credentials ?? 0,
        apiKeys: report.apiKeys.added + report.apiKeys.skipped,
        settings: report.settings.added + report.settings.skipped,
        operatorRecords: report.operatorRecords.added + report.operatorRecords.skipped,
        prompts: report.prompts.added + report.prompts.skipped,
        mcpServers: report.mcpServers.added + report.mcpServers.skipped,
      },
      merged: {
        connections: report.connections,
        apiKeys: report.apiKeys,
        settings: report.settings,
        operatorRecords: report.operatorRecords,
        prompts: report.prompts,
        mcpServers: report.mcpServers,
        tables: report.tables,
      },
      applied: report.applied,
      skipped: report.skipped,
      updated: report.updated,
      notCarried: vault ? [] : ['connection credentials'],
      includedSections: selection.sections.filter((section) => payloadSectionPresent(payload, section)),
    });
  });

  // ── Scheduled local backups ──────────────────────────────────────────────
  app.get('/v1/backup/schedule', (c) => {
    const denied = requireOwner(c);
    if (denied) return denied;
    return c.json({ schedule: readBackupSchedule(db) });
  });

  app.put('/v1/backup/schedule', async (c) => {
    const denied = requireOwner(c);
    if (denied) return denied;
    const parsed = await readBody(c);
    if (!parsed.ok) return parsed.response;
    const body = parsed.value;
    const result = saveBackupSchedule(db, vault, {
      ...(typeof body.enabled === 'boolean' ? { enabled: body.enabled } : {}),
      ...(typeof body.intervalHours === 'number' ? { intervalHours: body.intervalHours } : {}),
      ...(typeof body.folder === 'string' ? { folder: body.folder } : {}),
      ...(typeof body.retention === 'number' ? { retention: body.retention } : {}),
      ...(typeof body.passphrase === 'string' ? { passphrase: body.passphrase } : {}),
      ...(body.forgetPassphrase === true ? { forgetPassphrase: true } : {}),
    });
    if (!result.ok) return fail(c, 'INVALID_REQUEST', result.message);
    return c.json({ schedule: result.schedule });
  });

  app.post('/v1/backup/schedule/run', async (c) => {
    const denied = requireOwner(c);
    if (denied) return denied;
    const outcome = await runScheduledBackup(db, vault, source);
    if (!outcome.ok) return fail(c, 'INVALID_REQUEST', outcome.message);
    return c.json({ result: outcome.result, schedule: outcome.schedule });
  });
}

function payloadSectionPresent(payload: Loose, section: BackupSection): boolean {
  if (section === 'apiKeys') return Array.isArray(payload.keys);
  if (section === 'operatorRecords') return payload.operatorStores !== undefined;
  if (section === 'connections') return Array.isArray(payload.connections);
  if (section === 'settings') return Array.isArray(payload.settings);
  if (section === 'prompts') return Array.isArray(payload.prompts);
  if (section === 'mcpServers') return Array.isArray(payload.mcpServers);
  const tables = payload.tables;
  return Boolean(
    tables && typeof tables === 'object' && !Array.isArray(tables) && (tables as Loose)[section] !== undefined,
  );
}
