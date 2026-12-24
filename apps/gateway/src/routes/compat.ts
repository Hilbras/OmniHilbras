import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto';
import type { OpenAPIHono } from '@hono/zod-openapi';
import type { ChatMessage, Connection } from '@omnihilbras/contract';
import {
  budgetPeriodStart,
  type CredentialVault,
  connectionModelIds,
  credentialBearer,
  listConnections,
  newId,
  nowIso,
  openConnectionCredential,
  setConnectionCatalog,
  setConnectionEnabled,
} from '@omnihilbras/core';
import { effectiveBaseUrl, listKiroModels, type ProviderRegistry, probeProvider } from '@omnihilbras/providers';
import type { Database } from '@omnihilbras/state';
import type { Context } from 'hono';
import { streamSSE } from 'hono/streaming';
import { mergeBackupPayload } from '../backup-merge.ts';
import { BUILTIN_SKILLS } from '../builtin-skills.ts';
import type { GatewayConfig } from '../config.ts';
import { VERSION } from '../config.ts';
import type { AppEnv } from '../context.ts';
import { splitCustomProviders } from '../custom-providers.ts';
import { fail, isViewer, type Parsed, requireOwner } from '../http.ts';
import { refreshConnectionCatalog } from '../kiro-catalog.ts';
import { openMcpSecrets } from '../mcp-secrets.ts';
import { persistModelMeta } from '../model-meta.ts';
import {
  exportOperatorRecords,
  getOperatorRecord,
  listOperatorRecords,
  OPERATOR_SETTING_KEYS,
  type OperatorCollection,
  OperatorStoreError,
  removeOperatorRecord,
  saveOperatorRecord,
} from '../operator-stores.ts';
import { manifestProbeOptions, manifestProbeTarget } from '../probe-options.ts';
import { readConnectionQuota } from '../quota.ts';
import { latestPublishedRelease } from '../release-check.ts';
import {
  analyzeTokenSaver,
  headroomHealth,
  resolveTokenSaverConfig,
  retrievalStats,
  retrieveCompressed,
} from '../token-saver.ts';
import { isKeylessManifest, periodSince, readJsonSetting, v4Connection, v4Usage, writeJsonSetting } from '../v4.ts';
import {
  normalizePhaseConfig,
  normalizeRouterConfig,
  normalizeTargets,
  readVirtualModels,
  type VirtualModel,
  writeVirtualModels,
} from '../virtual-models.ts';
import { probeSavedConnection } from './connections.ts';

type Loose = Record<string, unknown>;

/** The compat routes take the v4 payloads, which are looser than the v5 Zod schemas. */
async function readBody(c: Context<AppEnv>): Promise<Parsed<Loose>> {
  try {
    const value: unknown = await c.req.json();
    if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
      return { ok: true, value: value as Loose };
    }
    return { ok: false, response: fail(c, 'INVALID_REQUEST', 'The request body must be a JSON object.') };
  } catch {
    return { ok: false, response: fail(c, 'INVALID_REQUEST', 'The request body must be valid JSON.') };
  }
}

function patchConnectionData(db: Database, id: string, patch: Loose): Connection | undefined {
  const row = db.prepare('SELECT data FROM connections WHERE id = ?').get(id) as unknown as
    | { data: string }
    | undefined;
  if (!row) return undefined;
  const data = JSON.parse(row.data) as Loose;
  db.prepare('UPDATE connections SET data = ?, updated_at = ? WHERE id = ?').run(
    JSON.stringify({ ...data, ...patch }),
    nowIso(),
    id,
  );
  return listConnections(db).find((connection) => connection.id === id);
}

function connectionApiKey(connection: Connection, vault: CredentialVault | undefined): string | undefined {
  const sealed = (connection as unknown as Loose).credential;
  if (typeof sealed !== 'string' || !vault) return undefined;
  return credentialBearer(
    openConnectionCredential(vault, connection.id, sealed, {
      endpoint: (connection as unknown as Loose).endpoint,
      endpointHash: (connection as unknown as Loose).credentialEndpointHash,
    }),
  );
}

/** Bound one account probe without leaving a live timer behind after it answers. */
async function within<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(message)), ms);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/** The per-account reading behind the provider badge; one probe per saved account. */
interface AccountHealth {
  connectionId: string;
  label: string;
  healthy: boolean;
  latencyMs?: number;
  checkedAt: string;
  message: string;
  httpStatus?: number;
  providerCode?: string;
  hint?: string;
}

/**
 * AES-256-GCM with a scrypt-derived key. The passphrase never leaves the request.
 *
 * New envelopes use N=2^17 (OWASP's current floor for r=8/p=1) and record the KDF parameters so
 * a future default can change without orphaning old backups. `openBackup` accepts the previous
 * N=2^15 default and clamps imported parameters: before this, a crafted envelope chose its own
 * N/r/maxmem and could ask the importer for an unbounded allocation.
 */
const BACKUP_KDF = { N: 2 ** 17, r: 8, p: 1, maxmem: 256 * 1024 * 1024 } as const;
const BACKUP_KDF_MIN_N = 2 ** 14;
const BACKUP_KDF_MAX_N = 2 ** 18;
const BACKUP_KDF_MAX_MEM = 256 * 1024 * 1024;

function sealBackup(passphrase: string, payload: Loose): Loose {
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const key = scryptSync(passphrase, salt, 32, BACKUP_KDF);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const data = Buffer.concat([cipher.update(JSON.stringify(payload), 'utf8'), cipher.final()]);
  return {
    // The outer tag v4 wrote and the dashboard's file picker checks. It is metadata, not a secret;
    // `openBackup` ignores it. Without it a backup exported by this build was rejected by its own
    // import dialog as "not an OmniHilbras backup envelope".
    format: 'omnihilbras-backup',
    version: 2,
    createdAt: nowIso(),
    algorithm: 'aes-256-gcm',
    kdf: 'scrypt',
    kdfParams: { ...BACKUP_KDF },
    salt: salt.toString('base64'),
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    data: data.toString('base64'),
  };
}

function openBackup(passphrase: string, backup: Loose): Loose {
  if (
    backup.algorithm !== 'aes-256-gcm' ||
    typeof backup.salt !== 'string' ||
    typeof backup.iv !== 'string' ||
    typeof backup.tag !== 'string' ||
    typeof backup.data !== 'string'
  ) {
    throw new Error('The backup is not an OmniHilbras AES-256-GCM envelope.');
  }
  const params = backup.kdfParams && typeof backup.kdfParams === 'object' ? (backup.kdfParams as Loose) : {};
  if (backup.kdf !== undefined && backup.kdf !== 'scrypt') {
    throw new Error('The backup uses an unsupported KDF.');
  }
  const N = typeof params.N === 'number' && params.N > 1 ? params.N : undefined;
  if (N !== undefined) {
    const r = typeof params.r === 'number' ? params.r : 8;
    const p = typeof params.p === 'number' ? params.p : 1;
    const maxmem = typeof params.maxmem === 'number' ? params.maxmem : 64 * 1024 * 1024;
    // Accept the previous default through the current one; anything outside the recorded range is
    // a malformed or hostile envelope, not a backup this build ever wrote.
    if (!Number.isInteger(N) || N < BACKUP_KDF_MIN_N || N > BACKUP_KDF_MAX_N) {
      throw new Error('The backup KDF parameters are outside the supported range.');
    }
    if (r !== 8 || p !== 1 || !Number.isFinite(maxmem) || maxmem > BACKUP_KDF_MAX_MEM) {
      throw new Error('The backup KDF parameters are outside the supported range.');
    }
  }
  const key = scryptSync(
    passphrase,
    Buffer.from(backup.salt, 'base64'),
    32,
    N
      ? {
          N,
          r: typeof params.r === 'number' ? params.r : 8,
          p: typeof params.p === 'number' ? params.p : 1,
          maxmem: typeof params.maxmem === 'number' ? params.maxmem : 64 * 1024 * 1024,
        }
      : undefined,
  );
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(backup.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(backup.tag, 'base64'));
  const plain = Buffer.concat([decipher.update(Buffer.from(backup.data, 'base64')), decipher.final()]);
  return JSON.parse(plain.toString('utf8')) as Loose;
}

/** Every table a full-workspace backup mirrors, in restore-safe order. */
const MIRRORED_TABLES = [
  'usage',
  'spend_entries',
  'budgets',
  'guardrails',
  'webhooks',
  'batches',
  'cache_entries',
] as const;

function dumpMirrored(db: Database): Record<string, Loose[]> {
  const tables: Record<string, Loose[]> = {};
  for (const table of MIRRORED_TABLES) tables[table] = db.prepare(`SELECT * FROM ${table}`).all() as unknown as Loose[];
  return tables;
}

function mirroredCounts(tables: Loose): Record<string, number> {
  if (!tables || typeof tables !== 'object') return {};
  const counts: Record<string, number> = {};
  for (const table of MIRRORED_TABLES) {
    const rows = (tables as Record<string, unknown>)[table];
    counts[table] = Array.isArray(rows) ? rows.length : 0;
  }
  return counts;
}

export function registerCompatRoutes(
  app: OpenAPIHono<AppEnv>,
  db: Database,
  vault: CredentialVault | undefined,
  registry: ProviderRegistry | undefined,
  config: GatewayConfig,
  onChanged?: () => void,
  dataDir?: string,
): void {
  const toV4 = (connection: Connection) =>
    v4Connection(db, connection, {
      keyless: isKeylessManifest(registry?.get(connection.providerId)),
    });

  /** The v4 shell's live-change feed. A heartbeat is enough: the pages re-read on each event. */
  app.get('/v1/events', (c) =>
    streamSSE(c, async (stream) => {
      let closed = false;
      stream.onAbort(() => {
        closed = true;
      });
      while (!closed) {
        await stream.writeSSE({ data: JSON.stringify({ type: 'state', at: nowIso() }) });
        await new Promise((resolve) => setTimeout(resolve, 4_000));
      }
    }),
  );

  app.get('/v1/system/update', async (c) => c.json(await latestPublishedRelease()));

  /**
   * Which workspace this page is talking to. The browser dashboard (20337) and the desktop app
   * (20198) are separate gateways; showing the data directory is the only reliable way to tell them
   * apart before exporting or importing a backup.
   */
  app.get('/v1/system/info', (c) =>
    c.json({
      version: config.version,
      dataDir: dataDir ?? null,
    }),
  );

  app.post('/v1/system/shutdown', (c) => {
    const denied = requireOwner(c);
    if (denied) return denied;
    setTimeout(() => process.kill(process.pid, 'SIGTERM'), 50);
    return c.json({ stopping: true });
  });

  /**
   * One provider, checked now.
   *
   * v4's route probed the provider, and the page's "Test account" button calls this route. Answering
   * from the last recorded check made the button a no-op — it only re-read a timestamp. The probe uses
   * the first enabled saved account's own credential; a successful check refreshes the catalog and the
   * router, a failed one is reported as degraded with the provider's words.
   */
  app.get('/v1/health/:providerId', async (c) => {
    const providerId = c.req.param('providerId');
    const manifest = registry?.get(providerId);
    if (!manifest) {
      return c.json({
        provider: {
          providerId,
          status: 'unavailable',
          verified: 'credential',
          message: 'This provider has no manifest in this gateway.',
          checkedAt: new Date(0).toISOString(),
        },
      });
    }
    // Every enabled account is checked. The page used to take the first one, so a provider with two
    // accounts reported one account's verdict as the provider's.
    const accounts = listConnections(db).filter((item) => item.providerId === providerId && item.enabled);
    if (accounts.length === 0) {
      return c.json({
        provider: {
          providerId,
          status: 'unavailable',
          verified: 'credential',
          message: 'No saved account to test.',
          checkedAt: new Date(0).toISOString(),
        },
      });
    }
    /**
     * Opening the page and then pressing Test must not probe twice, and a page opened minutes later
     * should not wait on a live probe just to render. A check younger than five minutes is returned
     * as-is with its original `checkedAt`; the Test button passes `force=1`.
     */
    const force = c.req.query('force') === '1';
    /**
     * A viewer key is read-only: it may read a recorded check, never start one. This route probes
     * with the stored credential and writes probe state, so a live check is an operator action.
     */
    const viewer = isViewer(c);
    if (force && viewer) {
      return fail(c, 'FORBIDDEN', 'A viewer API key cannot force a live provider check.');
    }
    const checkedAt = nowIso();
    const results = await Promise.all(
      accounts.map(async (connection): Promise<AccountHealth> => {
        const stored = (
          connection as unknown as {
            probe?: { verifiedAt?: string; latencyMs?: number; models?: string[] };
          }
        ).probe;
        if (!force && stored?.verifiedAt && Date.now() - Date.parse(stored.verifiedAt) < 300_000) {
          return {
            connectionId: connection.id,
            label: connection.label,
            healthy: true,
            ...(typeof stored.latencyMs === 'number' ? { latencyMs: stored.latencyMs } : {}),
            checkedAt: stored.verifiedAt,
            message: `Credential accepted · ${stored.models?.length ?? 0} models`,
          };
        }
        if (viewer) {
          // Nothing recent is recorded and a viewer may not start a check: report the last known
          // state instead of spending the stored credential on the caller's behalf.
          return {
            connectionId: connection.id,
            label: connection.label,
            healthy: stored?.verifiedAt !== undefined,
            checkedAt: stored?.verifiedAt ?? new Date(0).toISOString(),
            message: stored?.verifiedAt
              ? 'The last recorded check is older than five minutes; an owner key can refresh it.'
              : 'A viewer API key cannot run a live check.',
          };
        }
        try {
          const result = await within(
            probeSavedConnection(db, vault, connection, manifest, { force }),
            20_000,
            'The provider did not answer within 20 s.',
          );
          const accountCheckedAt = nowIso();
          if (result.ok) {
            return {
              connectionId: connection.id,
              label: connection.label,
              healthy: true,
              latencyMs: result.latencyMs,
              checkedAt: accountCheckedAt,
              message: `Credential accepted · ${result.models.length} models`,
            };
          }
          return {
            connectionId: connection.id,
            label: connection.label,
            healthy: false,
            latencyMs: result.latencyMs,
            checkedAt: accountCheckedAt,
            message: result.message ?? result.error ?? `The provider refused the credential (${result.status ?? 0}).`,
            ...(result.status === undefined ? {} : { httpStatus: result.status }),
            ...(result.providerCode ? { providerCode: result.providerCode } : {}),
            ...(result.hint ? { hint: result.hint } : {}),
          };
        } catch (error) {
          return {
            connectionId: connection.id,
            label: connection.label,
            healthy: false,
            checkedAt: nowIso(),
            message: error instanceof Error ? error.message : 'The credential could not be tested.',
          };
        }
      }),
    );
    if (results.some((result) => result.healthy)) onChanged?.();
    const healthy = results.filter((result) => result.healthy);
    const failed = results.filter((result) => !result.healthy);
    const status = failed.length === 0 ? 'healthy' : 'degraded';
    const firstFailure = failed[0];
    const latencies = results
      .map((result) => result.latencyMs)
      .filter((value): value is number => typeof value === 'number');
    return c.json({
      provider: {
        providerId,
        status,
        verified: 'credential',
        ...(latencies.length === 0 ? {} : { latencyMs: Math.max(...latencies) }),
        message:
          results.length === 1
            ? results[0]?.message
            : failed.length === 0
              ? `${healthy.length} accounts accepted their credentials.`
              : `${healthy.length} of ${results.length} accounts accepted; refused: ${failed.map((result) => result.label).join(', ')}`,
        checkedAt,
        ...(status === 'healthy' || !firstFailure
          ? {}
          : {
              ...(firstFailure.httpStatus === undefined ? {} : { httpStatus: firstFailure.httpStatus }),
              ...(firstFailure.providerCode ? { providerCode: firstFailure.providerCode } : {}),
              ...(firstFailure.hint ? { hint: firstFailure.hint } : {}),
            }),
        accounts: results,
      },
    });
  });

  // ── Virtual models ────────────────────────────────────────────────────────
  // `strategy: 'router'` is the oh/auto brain+specialist model the map router executes; every other
  // strategy is the older target-list combo. Both share one stored schema.
  app.get('/v1/virtual-models', (c) => c.json({ object: 'list' as const, data: readVirtualModels(db) }));

  app.post('/v1/virtual-models', async (c) => {
    const denied = requireOwner(c);
    if (denied) return denied;
    const parsed = await readBody(c);
    if (!parsed.ok) return parsed.response;
    const input = parsed.value;
    const id = typeof input.id === 'string' && input.id ? input.id : newId('vm');
    if (
      (input.strategy === 'router' || input.strategy === 'phase') &&
      typeof input.strategy === 'string' &&
      !id.startsWith('oh/')
    ) {
      return fail(c, 'INVALID_REQUEST', 'A routed virtual model id must start with "oh/".');
    }
    const now = nowIso();
    const models = readVirtualModels(db);
    const existing = models.find((model) => model.id === id);
    const strategy = typeof input.strategy === 'string' ? input.strategy : (existing?.strategy ?? 'priority');
    const saved: VirtualModel = {
      ...existing,
      ...input,
      id,
      name: typeof input.name === 'string' && input.name ? input.name : (existing?.name ?? id),
      enabled: input.enabled !== false,
      strategy,
      targets: Array.isArray(input.targets) ? normalizeTargets(input.targets) : (existing?.targets ?? []),
      ...(strategy === 'router' ? normalizeRouterConfig(input, existing) : {}),
      ...(strategy === 'phase' ? normalizePhaseConfig(input, existing) : {}),
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    writeVirtualModels(db, [...models.filter((model) => model.id !== id), saved]);
    onChanged?.();
    return c.json({ model: saved }, 201);
  });

  app.put('/v1/virtual-models/:id', async (c) => {
    const denied = requireOwner(c);
    if (denied) return denied;
    const parsed = await readBody(c);
    if (!parsed.ok) return parsed.response;
    const models = readVirtualModels(db);
    const existing = models.find((model) => model.id === c.req.param('id'));
    if (!existing) return fail(c, 'NOT_FOUND', 'Virtual model not found.');
    const strategy =
      typeof parsed.value.strategy === 'string' ? parsed.value.strategy : (existing.strategy ?? 'priority');
    if (strategy === 'router' && !existing.id.startsWith('oh/')) {
      return fail(c, 'INVALID_REQUEST', 'An auto-router model id must start with "oh/".');
    }
    if (strategy === 'phase' && !existing.id.startsWith('oh/')) {
      return fail(c, 'INVALID_REQUEST', 'A routed virtual model id must start with "oh/".');
    }
    const saved: VirtualModel = {
      ...existing,
      ...parsed.value,
      id: existing.id,
      strategy,
      targets: Array.isArray(parsed.value.targets) ? normalizeTargets(parsed.value.targets) : existing.targets,
      ...(strategy === 'router' ? normalizeRouterConfig(parsed.value, existing) : {}),
      ...(strategy === 'phase' ? normalizePhaseConfig(parsed.value, existing) : {}),
      createdAt: existing.createdAt,
      updatedAt: nowIso(),
    };
    writeVirtualModels(
      db,
      models.map((model) => (model.id === existing.id ? saved : model)),
    );
    onChanged?.();
    return c.json({ model: saved });
  });

  app.delete('/v1/virtual-models/:id', (c) => {
    const denied = requireOwner(c);
    if (denied) return denied;
    const models = readVirtualModels(db);
    const id = c.req.param('id');
    if (!models.some((model) => model.id === id)) return fail(c, 'NOT_FOUND', 'Virtual model not found.');
    writeVirtualModels(
      db,
      models.filter((model) => model.id !== id),
    );
    onChanged?.();
    return c.json({ deleted: true, id });
  });

  // ── Token saver ───────────────────────────────────────────────────────────
  /**
   * Savings recorded by the request path. The headline figures are SQL sums; the per-saver rows come
   * from the compact `compression` JSON written beside every usage row. No stored row means no
   * telemetry — it is not a measured zero.
   */
  function saverPeriodStart(period: string): string | undefined {
    if (period === 'today') {
      const start = new Date();
      start.setHours(0, 0, 0, 0);
      return start.toISOString();
    }
    if (period === 'yesterday') {
      const start = new Date();
      start.setHours(0, 0, 0, 0);
      return new Date(start.getTime() - 86_400_000).toISOString();
    }
    return periodSince(period);
  }

  app.get('/v1/token-saver/stats', (c) => {
    const period = c.req.query('period') ?? '7d';
    const since = saverPeriodStart(period);
    const rows = (since
      ? db
          .prepare(
            'SELECT provider_id, saved_tokens, saved_bytes, cached_tokens, cache_write_tokens, compression FROM usage WHERE at >= ?',
          )
          .all(since)
      : db
          .prepare(
            'SELECT provider_id, saved_tokens, saved_bytes, cached_tokens, cache_write_tokens, compression FROM usage',
          )
          .all()) as unknown as Array<{
      provider_id: string | null;
      saved_tokens: number;
      saved_bytes: number;
      cached_tokens: number;
      cache_write_tokens: number;
      compression: string | null;
    }>;
    const savers = new Map<
      string,
      {
        id: string;
        kind: string;
        requests: number;
        requestsWithSavings: number;
        ran: number;
        skipped: number;
        tokensSaved: number;
        bytesBefore: number;
        bytesAfter: number;
        bytesSaved: number;
        details: Record<string, number>;
      }
    >();
    const providers = new Map<
      string,
      { providerId: string; requests: number; tokensSaved: number; bytesSaved: number }
    >();
    let requestsWithTelemetry = 0;
    let requestsWithSavings = 0;
    let totalTokensSaved = 0;
    let totalBytesSaved = 0;
    let cacheRead = 0;
    let cacheWrite = 0;
    for (const row of rows) {
      cacheRead += Number(row.cached_tokens) || 0;
      cacheWrite += Number(row.cache_write_tokens) || 0;
      if (!row.compression) continue;
      requestsWithTelemetry += 1;
      const savedTokens = Number(row.saved_tokens) || 0;
      const savedBytes = Number(row.saved_bytes) || 0;
      if (savedTokens > 0 || savedBytes > 0) requestsWithSavings += 1;
      totalTokensSaved += savedTokens;
      totalBytesSaved += savedBytes;
      const providerId = row.provider_id ?? 'unattributed';
      const provider = providers.get(providerId) ?? { providerId, requests: 0, tokensSaved: 0, bytesSaved: 0 };
      provider.requests += 1;
      provider.tokensSaved += savedTokens;
      provider.bytesSaved += savedBytes;
      providers.set(providerId, provider);
      let telemetry: { savers?: Record<string, Loose> } = {};
      try {
        telemetry = JSON.parse(row.compression) as { savers?: Record<string, Loose> };
      } catch {
        continue;
      }
      for (const [id, raw] of Object.entries(telemetry.savers ?? {})) {
        if (!raw || typeof raw !== 'object') continue;
        const entry = raw as {
          kind?: unknown;
          state?: unknown;
          tokensSaved?: unknown;
          bytesBefore?: unknown;
          bytesAfter?: unknown;
          detail?: unknown;
        };
        const saver = savers.get(id) ?? {
          id,
          kind: typeof entry.kind === 'string' ? entry.kind : 'text',
          requests: 0,
          requestsWithSavings: 0,
          ran: 0,
          skipped: 0,
          tokensSaved: 0,
          bytesBefore: 0,
          bytesAfter: 0,
          bytesSaved: 0,
          details: {},
        };
        saver.requests += 1;
        if (entry.state === 'skipped') {
          saver.skipped += 1;
          if (typeof entry.detail === 'string' && entry.detail) {
            saver.details[entry.detail] = (saver.details[entry.detail] ?? 0) + 1;
          }
        } else {
          saver.ran += 1;
        }
        const tokens = Number(entry.tokensSaved) || 0;
        if (tokens > 0) saver.requestsWithSavings += 1;
        saver.tokensSaved += tokens;
        saver.bytesBefore += Math.max(0, Number(entry.bytesBefore) || 0);
        saver.bytesAfter += Math.max(0, Number(entry.bytesAfter) || 0);
        saver.bytesSaved += Math.max(0, (Number(entry.bytesBefore) || 0) - (Number(entry.bytesAfter) || 0));
        savers.set(id, saver);
      }
    }
    return c.json({
      period,
      ...(since ? { since } : {}),
      requests: rows.length,
      requestsWithTelemetry,
      requestsWithSavings,
      totalTokensSaved,
      totalBytesSaved,
      cache: { read: cacheRead, write: cacheWrite },
      savers: [...savers.values()].sort((a, b) => b.tokensSaved - a.tokensSaved),
      byProvider: [...providers.values()].sort((a, b) => b.tokensSaved - a.tokensSaved),
    });
  });

  app.post('/v1/token-saver/analyze', async (c) => {
    const parsed = await readBody(c);
    if (!parsed.ok) return parsed.response;
    const messages = Array.isArray(parsed.value.messages)
      ? parsed.value.messages.filter((message): message is Loose => message !== null && typeof message === 'object')
      : typeof parsed.value.text === 'string' && parsed.value.text.trim()
        ? [{ role: 'user', content: parsed.value.text }]
        : undefined;
    if (!messages || messages.length === 0) {
      return fail(c, 'INVALID_REQUEST', 'Send `messages` or a non-empty `text`.');
    }
    if (messages.length > 500) return fail(c, 'INVALID_REQUEST', 'The analysis accepts at most 500 messages.');
    return c.json(analyzeTokenSaver(messages as ChatMessage[], resolveTokenSaverConfig(db)));
  });

  app.get('/v1/token-saver/retrieval/stats', (c) => c.json(retrievalStats()));

  app.get('/v1/token-saver/headroom/health', async (c) => c.json(await headroomHealth(resolveTokenSaverConfig(db))));

  app.get('/v1/token-saver/:id', (c) => {
    const id = c.req.param('id');
    if (!/^[a-f0-9]{12}$/.test(id)) return fail(c, 'INVALID_REQUEST', 'The retrieval id is not valid.');
    const content = retrieveCompressed(id);
    if (content === undefined) {
      return fail(c, 'NOT_FOUND', 'That token-saver entry has expired or was never stored.');
    }
    return c.json({ id, content });
  });

  // ── Skills ────────────────────────────────────────────────────────────────
  /**
   * Stored skills.
   *
   * The v4 store persisted these in `skills.json`. v5 keeps the same record shape in its settings
   * store, so the dashboard's Skills page and backup/restore share one source. Storing a skill does
   * not apply it to a provider turn yet; the page and this API say so instead of pretending.
   */
  type SkillRecord = {
    id: string;
    name: string;
    description: string;
    content: string;
    enabled: boolean;
    createdAt: string;
    updatedAt: string;
    builtin?: boolean;
  };
  const skillIdPattern = /^[A-Za-z0-9][A-Za-z0-9._:/-]*$/;
  const readSkills = (): SkillRecord[] => {
    const state = readJsonSetting<{ skills?: unknown }>(db, 'v5.skills', {});
    const builtinIds = new Set(BUILTIN_SKILLS.map((skill) => skill.id));
    const stored = Array.isArray(state.skills)
      ? state.skills.filter(
          (skill): skill is SkillRecord =>
            !!skill &&
            typeof skill === 'object' &&
            typeof (skill as SkillRecord).id === 'string' &&
            typeof (skill as SkillRecord).name === 'string' &&
            !builtinIds.has((skill as SkillRecord).id),
        )
      : [];
    return [...BUILTIN_SKILLS, ...stored].sort((a, b) => a.id.localeCompare(b.id));
  };
  const writeSkills = (skills: SkillRecord[]): void => writeJsonSetting(db, 'v5.skills', { version: 1, skills });

  app.get('/v1/skills', (c) => c.json({ object: 'list' as const, data: readSkills() }));

  app.get('/v1/skills/:id', (c) => {
    const skill = readSkills().find((item) => item.id === c.req.param('id'));
    return skill ? c.json({ skill }) : fail(c, 'NOT_FOUND', 'That skill does not exist.');
  });

  app.post('/v1/skills', async (c) => {
    const denied = requireOwner(c);
    if (denied) return denied;
    const parsed = await readBody(c);
    if (!parsed.ok) return parsed.response;
    const id = typeof parsed.value.id === 'string' ? parsed.value.id.trim() : '';
    if (!skillIdPattern.test(id)) {
      return fail(c, 'INVALID_REQUEST', 'id must be non-empty and contain only letters, numbers, . _ : / -');
    }
    const skills = readSkills();
    if (skills.some((item) => item.id === id)) return fail(c, 'CONFLICT', 'A skill with that id already exists.');
    const now = nowIso();
    const skill: SkillRecord = {
      id,
      name: typeof parsed.value.name === 'string' && parsed.value.name.trim() ? parsed.value.name.trim() : id,
      description: typeof parsed.value.description === 'string' ? parsed.value.description : '',
      content: typeof parsed.value.content === 'string' ? parsed.value.content : '',
      enabled: typeof parsed.value.enabled === 'boolean' ? parsed.value.enabled : true,
      createdAt: now,
      updatedAt: now,
    };
    writeSkills([...skills, skill]);
    return c.json({ skill }, 201);
  });

  app.put('/v1/skills/:id', async (c) => {
    const denied = requireOwner(c);
    if (denied) return denied;
    const parsed = await readBody(c);
    if (!parsed.ok) return parsed.response;
    const id = c.req.param('id');
    const skills = readSkills();
    const existing = skills.find((item) => item.id === id);
    if (!existing) return fail(c, 'NOT_FOUND', 'That skill does not exist.');
    if (existing.builtin) return fail(c, 'FORBIDDEN', 'Built-in skills are read-only.');
    const skill: SkillRecord = {
      ...existing,
      ...(typeof parsed.value.name === 'string' ? { name: parsed.value.name } : {}),
      ...(typeof parsed.value.description === 'string' ? { description: parsed.value.description } : {}),
      ...(typeof parsed.value.content === 'string' ? { content: parsed.value.content } : {}),
      ...(typeof parsed.value.enabled === 'boolean' ? { enabled: parsed.value.enabled } : {}),
      updatedAt: nowIso(),
    };
    writeSkills(skills.map((item) => (item.id === id ? skill : item)));
    return c.json({ skill });
  });

  app.delete('/v1/skills/:id', (c) => {
    const denied = requireOwner(c);
    if (denied) return denied;
    const id = c.req.param('id');
    const skills = readSkills();
    const existing = skills.find((item) => item.id === id);
    if (!existing) return fail(c, 'NOT_FOUND', 'That skill does not exist.');
    if (existing.builtin) return fail(c, 'FORBIDDEN', 'Built-in skills are read-only.');
    writeSkills(skills.filter((item) => item.id !== id));
    return c.json({ deleted: true, id });
  });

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
              readSkills().map((skill) => ({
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
          const skill = readSkills().find((item) => item.id === args.id);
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

  // ── Operator stores ───────────────────────────────────────────────────────
  // v4 kept proxy pools, tunnels and MITM profiles in their own encrypted files. v5 keeps the same
  // records in the settings table, sealed with the credential vault; the public shape redacts proxy
  // credentials and tunnel tokens. HTTP(S) pools are applied to provider egress at dispatch; tunnels
  // and MITM profiles remain stores (see proxyPoolFailure and packages/providers/src/proxy.ts).
  const operatorCollections: Record<string, OperatorCollection> = {
    '/v1/mitm': 'mitm',
    '/v1/proxy-pools': 'proxyPools',
    '/v1/tunnels': 'tunnels',
  };
  const operatorLabel: Record<OperatorCollection, string> = {
    proxyPools: 'proxy pool',
    tunnels: 'tunnel',
    mitm: 'MITM profile',
  };
  const operatorFailure = (c: Context<AppEnv>, error: unknown): Response => {
    if (error instanceof OperatorStoreError) return fail(c, error.code, error.message);
    throw error;
  };
  for (const [base, collection] of Object.entries(operatorCollections)) {
    app.get(base, (c) => {
      const denied = requireOwner(c);
      if (denied) return denied;
      return c.json({ object: 'list' as const, data: listOperatorRecords(db, vault, collection) });
    });

    app.get(`${base}/:id`, (c) => {
      const denied = requireOwner(c);
      if (denied) return denied;
      const record = getOperatorRecord(db, vault, collection, c.req.param('id'));
      return record
        ? c.json({ [collection === 'proxyPools' ? 'proxyPool' : collection === 'tunnels' ? 'tunnel' : 'mitm']: record })
        : fail(c, 'NOT_FOUND', `That ${operatorLabel[collection]} does not exist.`);
    });

    app.post(base, async (c) => {
      const denied = requireOwner(c);
      if (denied) return denied;
      const parsed = await readBody(c);
      if (!parsed.ok) return parsed.response;
      try {
        return c.json({ record: saveOperatorRecord(db, vault, collection, parsed.value) }, 201);
      } catch (error) {
        return operatorFailure(c, error);
      }
    });

    for (const method of ['put', 'patch'] as const) {
      app[method](`${base}/:id`, async (c) => {
        const denied = requireOwner(c);
        if (denied) return denied;
        const parsed = await readBody(c);
        if (!parsed.ok) return parsed.response;
        try {
          return c.json({
            record: saveOperatorRecord(db, vault, collection, { ...parsed.value, id: c.req.param('id') }),
          });
        } catch (error) {
          return operatorFailure(c, error);
        }
      });
    }

    app.delete(`${base}/:id`, (c) => {
      const denied = requireOwner(c);
      if (denied) return denied;
      const id = c.req.param('id');
      return removeOperatorRecord(db, vault, collection, id)
        ? c.json({ deleted: true, id })
        : fail(c, 'NOT_FOUND', `That ${operatorLabel[collection]} does not exist.`);
    });
  }

  // ── API-key enforcement ────────────────────────────────────────────────────
  app.put('/v1/settings/require-api-key', async (c) => {
    const denied = requireOwner(c);
    if (denied) return denied;
    const parsed = await readBody(c);
    if (!parsed.ok) return parsed.response;
    if (typeof parsed.value.requireApiKey !== 'boolean')
      return fail(c, 'INVALID_REQUEST', 'requireApiKey must be a boolean.');
    writeJsonSetting(db, 'requireApiKey', parsed.value.requireApiKey);
    return c.json({ requireApiKey: parsed.value.requireApiKey });
  });

  // ── Spend ──────────────────────────────────────────────────────────────────
  app.get('/v1/spend', (c) => {
    const scope = c.req.query('scope') === 'workspace' ? 'workspace' : 'key';
    const id = c.req.query('id') ?? '';
    const period = (c.req.query('period') as 'day' | 'week' | 'month' | 'total' | undefined) ?? 'month';
    /**
     * The same window `evaluateBudget` uses (finding 005): the budget gate sums `spend_entries`,
     * the page sums `usage`, and both must agree. A key's stored `budget_period` wins over the
     * query when the caller asks for the key's own period; the query still narrows the displayed
     * spend window.
     */
    const keyBudget =
      scope === 'key' && id
        ? (db.prepare('SELECT budget_micro_usd, budget_period FROM api_keys WHERE id = ?').get(id) as unknown as
            | { budget_micro_usd: number | null; budget_period: string | null }
            | undefined)
        : undefined;
    const storedPeriod =
      keyBudget?.budget_period === 'day' ||
      keyBudget?.budget_period === 'week' ||
      keyBudget?.budget_period === 'month' ||
      keyBudget?.budget_period === 'total'
        ? keyBudget.budget_period
        : undefined;
    const effectivePeriod = storedPeriod ?? period;
    const sinceDay = budgetPeriodStart(effectivePeriod, new Date());
    const clauses = ['at >= ?'];
    const params: string[] = [sinceDay];
    if (scope === 'key' && id) {
      clauses.push('api_key_id = ?');
      params.push(id);
    }
    const row = db
      .prepare(
        `SELECT COUNT(*) AS requests,
                COALESCE(SUM(prompt_tokens + completion_tokens), 0) AS tokens,
                COALESCE(SUM(cost_micro_usd), 0) AS cost,
                COUNT(CASE WHEN cost_micro_usd IS NULL THEN 1 END) AS unpriced
         FROM usage WHERE ${clauses.join(' AND ')}`,
      )
      .get(...params) as unknown as { requests: number; tokens: number; cost: number; unpriced: number };
    const budget = keyBudget?.budget_micro_usd ?? null;
    return c.json({
      ledger: true,
      scope,
      id,
      period,
      spend: {
        usd: Number(row.cost) / 1_000_000,
        usdMicros: Number(row.cost),
        tokens: Number(row.tokens),
        requests: Number(row.requests),
        unpricedRequests: Number(row.unpriced),
        heldUsd: 0,
      },
      ...(budget === null || budget === undefined
        ? {}
        : { budget: { usd: Number(budget) / 1_000_000, period: effectivePeriod } }),
      status: {
        allowed: budget === null || budget === undefined ? true : Number(row.cost) < Number(budget),
        ...(budget === null || budget === undefined
          ? {}
          : { remainingUsd: Math.max(0, (Number(budget) - Number(row.cost)) / 1_000_000) }),
        resetAt: new Date(Date.now() + 30 * 86_400_000).toISOString(),
      },
    });
  });

  // ── OpenCode runtime ───────────────────────────────────────────────────────
  const runtimeState = {
    installed: false,
    serviceRunning: false,
    installPath: '',
    message: 'This gateway does not manage a local OpenCode runtime.',
  };
  app.get('/v1/runtime/opencode', (c) => c.json(runtimeState));
  app.post('/v1/runtime/opencode/install', (c) => c.json(runtimeState));
  app.post('/v1/runtime/opencode/start', (c) => fail(c, 'NOT_SUPPORTED', runtimeState.message));

  // ── Backup ─────────────────────────────────────────────────────────────────
  app.post('/v1/backup/export', async (c) => {
    const denied = requireOwner(c);
    if (denied) return denied;
    const parsed = await readBody(c);
    if (!parsed.ok) return parsed.response;
    if (typeof parsed.value.passphrase !== 'string' || parsed.value.passphrase.length < 12) {
      return fail(c, 'INVALID_REQUEST', 'The passphrase must be at least 12 characters.');
    }
    let unreadableCredentials = 0;
    const connections = listConnections(db).map((connection) => {
      const copy = { ...connection } as Loose;
      const sealed = copy.credential;
      delete copy.credential;
      let credential: Loose | null = null;
      if (typeof sealed === 'string' && vault) {
        try {
          credential = vault.open<Loose>(connection.id, sealed);
        } catch {
          // One corrupted envelope must not make the whole workspace unexportable. The account row
          // still travels, its credential is reported as not carried, and the preview says so.
          unreadableCredentials += 1;
        }
      }
      return { record: copy, credential };
    });
    const keys = db
      .prepare(
        'SELECT id, name, key_hash, prefix, role, allowlist, enabled, limits, created_at, updated_at, revoked_at, budget_micro_usd, budget_period FROM api_keys',
      )
      .all() as unknown as Loose[];
    const settings = (db.prepare('SELECT key, value, updated_at FROM settings').all() as unknown as Loose[]).filter(
      (setting) => !OPERATOR_SETTING_KEYS.includes(String(setting.key)),
    );
    const operatorStores = exportOperatorRecords(db, vault);
    const prompts = db.prepare('SELECT * FROM prompts').all() as unknown as Loose[];
    const mcpServers = (db.prepare('SELECT * FROM mcp_servers').all() as unknown as Loose[]).map((row) => {
      let config: Record<string, unknown> = {};
      try {
        config = JSON.parse(String(row.config)) as Record<string, unknown>;
      } catch {
        config = {};
      }
      // Sealed rows would otherwise be undecryptable in the destination workspace. The backup is
      // already encrypted under the passphrase, so its payload carries plaintext and every
      // destination seals it with its own KEK (see mergeMcpServers).
      const opened = openMcpSecrets(config, vault);
      if (opened.env) config.env = opened.env;
      if (opened.headers) config.headers = opened.headers;
      delete config.secretsSealed;
      delete config.secretsAad;
      delete config.envNames;
      delete config.headerNames;
      return { ...row, config: JSON.stringify(config) };
    });
    const tables = dumpMirrored(db);
    const payload = {
      version: 2,
      createdAt: nowIso(),
      source: { dataDir: dataDir ?? null, version: config.version },
      connections,
      keys,
      settings,
      operatorStores,
      prompts,
      mcpServers,
      tables,
    };
    return c.json({
      backup: sealBackup(parsed.value.passphrase, payload),
      sections: {
        connections: connections.length,
        // Provider keys and tokens live inside `connections`. Count them separately so the preview
        // shows how many accounts actually carry a credential, not only how many rows exist.
        credentials: connections.filter((row) => row.credential != null).length,
        // Only non-zero in the export response: a sealed envelope that no longer opens is left as a
        // null credential so the row and the rest of the workspace still travel.
        credentialsUnreadable: unreadableCredentials,
        apiKeys: keys.length,
        settings: settings.length,
        operatorRecords: operatorStores.proxyPools.length + operatorStores.tunnels.length + operatorStores.mitm.length,
        prompts: prompts.length,
        mcpServers: mcpServers.length,
        usage: tables.usage?.length ?? 0,
        spendEntries: tables.spend_entries?.length ?? 0,
        budgets: tables.budgets?.length ?? 0,
        guardrails: tables.guardrails?.length ?? 0,
        webhooks: tables.webhooks?.length ?? 0,
        batches: tables.batches?.length ?? 0,
        cacheEntries: tables.cache_entries?.length ?? 0,
      },
    });
  });

  app.post('/v1/backup/verify', async (c) => {
    const denied = requireOwner(c);
    if (denied) return denied;
    const parsed = await readBody(c);
    if (!parsed.ok) return parsed.response;
    if (
      typeof parsed.value.passphrase !== 'string' ||
      typeof parsed.value.backup !== 'object' ||
      parsed.value.backup === null
    ) {
      return fail(c, 'INVALID_REQUEST', 'A passphrase and a backup envelope are required.');
    }
    try {
      const payload = openBackup(parsed.value.passphrase, parsed.value.backup as Loose);
      return c.json({
        valid: true,
        version: Number(payload.version ?? 1),
        createdAt: String(payload.createdAt ?? ''),
        source: payload.source ?? null,
        sections: {
          connections: Array.isArray(payload.connections) ? payload.connections.length : 0,
          credentials: Array.isArray(payload.connections)
            ? payload.connections.filter((entry) => (entry as { credential?: unknown })?.credential != null).length
            : 0,
          apiKeys: Array.isArray(payload.keys) ? payload.keys.length : 0,
          settings: Array.isArray(payload.settings) ? payload.settings.length : 0,
          operatorRecords:
            typeof payload.operatorStores === 'object' && payload.operatorStores !== null
              ? (['proxyPools', 'tunnels', 'mitm'] as const).reduce((total, kind) => {
                  const rows = (payload.operatorStores as Loose)[kind];
                  return total + (Array.isArray(rows) ? rows.length : 0);
                }, 0)
              : 0,
          prompts: Array.isArray(payload.prompts) ? payload.prompts.length : 0,
          mcpServers: Array.isArray(payload.mcpServers) ? payload.mcpServers.length : 0,
          ...mirroredCounts(payload.tables as Loose),
        },
        notCarried: [],
      });
    } catch {
      return fail(c, 'INVALID_REQUEST', 'The backup could not be opened with that passphrase.');
    }
  });

  app.post('/v1/backup/import', async (c) => {
    const denied = requireOwner(c);
    if (denied) return denied;
    const parsed = await readBody(c);
    if (!parsed.ok) return parsed.response;
    if (
      typeof parsed.value.passphrase !== 'string' ||
      typeof parsed.value.backup !== 'object' ||
      parsed.value.backup === null
    ) {
      return fail(c, 'INVALID_REQUEST', 'A passphrase and a backup envelope are required.');
    }
    let payload: Loose;
    try {
      payload = openBackup(parsed.value.passphrase, parsed.value.backup as Loose);
    } catch {
      return fail(c, 'INVALID_REQUEST', 'The backup could not be opened with that passphrase.');
    }
    let report: ReturnType<typeof mergeBackupPayload>;
    /**
     * A backup restores data, not trust. Imported API-key roles are downgraded to viewer and
     * imported MCP servers arrive disabled unless the caller explicitly asks to trust the file;
     * those rows are executable configuration (a command line, a hash whose plaintext the file's
     * author chose).
     */
    const trustKeys = parsed.value.trustKeys === true;
    const trustMcp = parsed.value.trustMcp === true;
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
    const tableSections = Object.fromEntries(
      Object.entries(report.tables).map(([table, counts]) => [table, counts.added]),
    );
    const carried = Array.isArray(payload.connections) ? payload.connections.length : 0;
    const credentials = Array.isArray(payload.connections)
      ? payload.connections.filter((entry) => (entry as { credential?: unknown })?.credential != null).length
      : 0;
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
        credentials,
        apiKeys: report.apiKeys.added,
        settings: report.settings.added,
        operatorRecords: report.operatorRecords.added,
        prompts: report.prompts.added,
        mcpServers: report.mcpServers.added,
        ...tableSections,
      },
      carried: {
        connections: carried,
        credentials,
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
    });
  });

  // ── Connection sub-routes ──────────────────────────────────────────────────

  /** The Add-account dialog's Check button: test a candidate key without saving it. */
  app.post('/v1/connections/:providerId/check', async (c) => {
    const denied = requireOwner(c);
    if (denied) return denied;
    const parsed = await readBody(c);
    if (!parsed.ok) return parsed.response;
    const providerId = c.req.param('providerId');
    const manifest = registry?.get(providerId);
    if (!manifest) return fail(c, 'NOT_SUPPORTED', 'This provider has no manifest.');
    const apiKey = typeof parsed.value.apiKey === 'string' ? parsed.value.apiKey : undefined;
    const baseUrl =
      typeof parsed.value.endpoint === 'string' && parsed.value.endpoint ? parsed.value.endpoint : manifest.baseUrl;
    if (manifest.catalog?.kind === 'kiro') {
      if (!apiKey) return fail(c, 'INVALID_REQUEST', 'A Kiro API key is required.');
      const started = Date.now();
      const catalog = await listKiroModels({ accessToken: apiKey, authMethod: 'api_key', region: 'us-east-1' }).catch(
        () => null,
      );
      if (!catalog) return fail(c, 'PROVIDER_ERROR', 'Kiro refused the API key or returned no models.');
      return c.json({
        providerId,
        valid: true,
        checkedAt: nowIso(),
        latencyMs: Date.now() - started,
      });
    }
    const probe = await probeProvider(
      manifestProbeTarget(manifest, { baseUrl, ...(apiKey ? { apiKey } : {}) }),
      manifestProbeOptions(manifest),
    );
    if (!probe.ok) {
      return fail(c, 'PROVIDER_ERROR', `The provider refused the credential (${probe.status}).`, {
        provider: providerId,
        status: probe.status,
        ...((probe.message ?? probe.error) ? { providerMessage: probe.message ?? probe.error } : {}),
        ...(probe.providerCode ? { providerCode: probe.providerCode } : {}),
        ...(probe.hint ? { hint: probe.hint } : {}),
        ...(probe.retryAfterMs === undefined ? {} : { retryAfterMs: probe.retryAfterMs }),
      });
    }
    return c.json({
      providerId,
      valid: true,
      checkedAt: nowIso(),
      latencyMs: probe.latencyMs,
    });
  });

  app.post('/v1/connections/:id/models', async (c) => {
    const denied = requireOwner(c);
    if (denied) return denied;
    const parsed = await readBody(c);
    if (!parsed.ok) return parsed.response;
    const added = Array.isArray(parsed.value.modelIds) ? parsed.value.modelIds.map(String) : [];
    const existing = listConnections(db).find((item) => item.id === c.req.param('id'));
    if (!existing) return fail(c, 'NOT_FOUND', 'Connection not found.');
    const probe = ((existing as unknown as Loose).probe ?? {}) as { models?: string[]; verifiedAt?: string };
    const models = [...new Set([...connectionModelIds(existing), ...added])];
    // A hand-added id must not turn an unverified account into a "verified" one; it joins the public
    // catalog in that case, and only a checked connection's `probe` carries a verifiedAt.
    const saved = patchConnectionData(
      db,
      existing.id,
      probe.verifiedAt ? { probe: { ...probe, models } } : { catalog: { models, fetchedAt: nowIso() } },
    );
    onChanged?.();
    return saved ? c.json({ connection: toV4(saved) }) : fail(c, 'NOT_FOUND', 'Connection not found.');
  });

  app.delete('/v1/connections/:id/models', async (c) => {
    const denied = requireOwner(c);
    if (denied) return denied;
    const parsed = await readBody(c);
    if (!parsed.ok) return parsed.response;
    const removed = new Set(Array.isArray(parsed.value.modelIds) ? parsed.value.modelIds.map(String) : []);
    const existing = listConnections(db).find((item) => item.id === c.req.param('id'));
    if (!existing) return fail(c, 'NOT_FOUND', 'Connection not found.');
    const probe = ((existing as unknown as Loose).probe ?? {}) as { models?: string[]; verifiedAt?: string };
    const models = removed.size === 0 ? [] : connectionModelIds(existing).filter((model) => !removed.has(model));
    const saved = patchConnectionData(
      db,
      existing.id,
      probe.verifiedAt ? { probe: { ...probe, models } } : { catalog: { models, fetchedAt: nowIso() } },
    );
    onChanged?.();
    return saved ? c.json({ connection: toV4(saved) }) : fail(c, 'NOT_FOUND', 'Connection not found.');
  });

  app.post('/v1/connections/:id/models/refresh', async (c) => {
    const denied = requireOwner(c);
    if (denied) return denied;
    const existing = listConnections(db).find((item) => item.id === c.req.param('id'));
    if (!existing) return fail(c, 'NOT_FOUND', 'Connection not found.');
    const manifest = registry?.get(existing.providerId);
    if (!manifest) return fail(c, 'NOT_SUPPORTED', 'This provider has no manifest.');
    if (manifest.catalog) {
      const catalog = await refreshConnectionCatalog(db, vault, existing, manifest);
      if (!catalog.ok) {
        return fail(c, 'PROVIDER_ERROR', catalog.error ?? 'The provider refused the model catalog request.');
      }
      onChanged?.();
      const saved = listConnections(db).find((item) => item.id === existing.id);
      return saved ? c.json({ connection: toV4(saved) }) : fail(c, 'NOT_FOUND', 'Connection not found.');
    }
    const apiKey = connectionApiKey(existing, vault);
    // A v4-imported endpoint is the site origin; the manifest knows the API prefix the adapter
    // needs. A custom endpoint on another origin is kept (`effectiveBaseUrl`).
    const baseUrl = effectiveBaseUrl(
      manifest.baseUrl,
      typeof (existing as unknown as { endpoint?: unknown }).endpoint === 'string'
        ? (existing as unknown as { endpoint: string }).endpoint
        : undefined,
    );
    const probe = await probeProvider(
      manifestProbeTarget(manifest, { baseUrl, ...(apiKey ? { apiKey } : {}) }),
      manifestProbeOptions(manifest),
    );
    /*
     * A provider with a public catalog (Hugging Face, NVIDIA) answers `/models` even when this token
     * is refused. Storing that read is not a false success — the list is fresh, and Test still reports
     * the credential refusal — so the button updates what it actually read. With no catalog there is
     * nothing to show and the refusal is the whole answer.
     */
    if (!probe.ok) {
      if (probe.models.length > 0) {
        setConnectionCatalog(db, existing.id, probe.models, probe.modelMeta);
        onChanged?.();
        const saved = listConnections(db).find((item) => item.id === existing.id);
        return saved
          ? c.json({
              connection: toV4(saved),
              warning:
                probe.message ??
                probe.error ??
                `The credential was refused (${probe.status}); the public catalog was still read.`,
            })
          : fail(c, 'NOT_FOUND', 'Connection not found.');
      }
      return fail(c, 'PROVIDER_ERROR', `The provider refused the model catalog request (${probe.status}).`, {
        provider: existing.providerId,
        status: probe.status,
        ...((probe.message ?? probe.error) ? { providerMessage: probe.message ?? probe.error } : {}),
        ...(probe.providerCode ? { providerCode: probe.providerCode } : {}),
        ...(probe.hint ? { hint: probe.hint } : {}),
        ...(probe.retryAfterMs === undefined ? {} : { retryAfterMs: probe.retryAfterMs }),
      });
    }
    const saved = patchConnectionData(db, existing.id, {
      probe: { verifiedAt: nowIso(), models: probe.models, latencyMs: probe.latencyMs },
    });
    persistModelMeta(db, existing.id, probe.modelMeta);
    onChanged?.();
    return saved ? c.json({ connection: toV4(saved) }) : fail(c, 'NOT_FOUND', 'Connection not found.');
  });

  app.put('/v1/connections/:id/enabled', async (c) => {
    const denied = requireOwner(c);
    if (denied) return denied;
    const parsed = await readBody(c);
    if (!parsed.ok) return parsed.response;
    if (typeof parsed.value.enabled !== 'boolean') return fail(c, 'INVALID_REQUEST', 'enabled must be a boolean.');
    if (!setConnectionEnabled(db, c.req.param('id'), parsed.value.enabled))
      return fail(c, 'NOT_FOUND', 'Connection not found.');
    const saved = listConnections(db).find((item) => item.id === c.req.param('id'));
    onChanged?.();
    return saved ? c.json({ connection: toV4(saved) }) : fail(c, 'NOT_FOUND', 'Connection not found.');
  });

  app.put('/v1/connections/:id/responsibility', async (c) => {
    const denied = requireOwner(c);
    if (denied) return denied;
    const parsed = await readBody(c);
    if (!parsed.ok) return parsed.response;
    const responsibility = {
      ...(typeof parsed.value.owner === 'string' && parsed.value.owner ? { owner: parsed.value.owner } : {}),
      ...(typeof parsed.value.purpose === 'string' && parsed.value.purpose ? { purpose: parsed.value.purpose } : {}),
    };
    const saved = patchConnectionData(db, c.req.param('id'), { responsibility });
    return saved ? c.json({ connection: toV4(saved) }) : fail(c, 'NOT_FOUND', 'Connection not found.');
  });

  app.put('/v1/connections/:id/resilience', async (c) => {
    const denied = requireOwner(c);
    if (denied) return denied;
    const parsed = await readBody(c);
    if (!parsed.ok) return parsed.response;
    const existing = listConnections(db).find((item) => item.id === c.req.param('id'));
    if (!existing) return fail(c, 'NOT_FOUND', 'Connection not found.');
    const current = ((existing as unknown as Loose).resilience ?? {}) as Loose;
    const saved = patchConnectionData(db, existing.id, { resilience: { ...current, ...parsed.value } });
    return saved ? c.json({ connection: toV4(saved) }) : fail(c, 'NOT_FOUND', 'Connection not found.');
  });

  app.put('/v1/providers/:id/strategy', async (c) => {
    const denied = requireOwner(c);
    if (denied) return denied;
    const parsed = await readBody(c);
    if (!parsed.ok) return parsed.response;
    const strategy = parsed.value.strategy;
    if (strategy !== 'priority' && strategy !== 'round-robin' && strategy !== 'fastest') {
      return fail(c, 'INVALID_REQUEST', 'strategy must be priority, round-robin or fastest.');
    }
    writeJsonSetting(db, `v4.strategy.${c.req.param('id')}`, strategy);
    // The router reads the strategy when it is built, so a change applies to the next request.
    onChanged?.();
    return c.json({ providerId: c.req.param('id'), strategy });
  });

  app.get('/v1/connections/:id/quota', async (c) => {
    const denied = requireOwner(c);
    if (denied) return denied;
    // A quota read calls the provider's meter with the stored credential: an operator action.
    if (isViewer(c)) return fail(c, 'FORBIDDEN', 'A viewer API key cannot read a live provider quota.');
    const connection = listConnections(db).find((item) => item.id === c.req.param('id'));
    if (!connection) return fail(c, 'NOT_FOUND', 'Connection not found.');
    const manifest = registry?.get(connection.providerId);
    if (!manifest) return fail(c, 'NOT_SUPPORTED', 'This provider has no manifest.');
    try {
      const reading = await readConnectionQuota(db, vault, connection, manifest);
      return c.json({ object: 'quota' as const, ...reading });
    } catch (error) {
      return fail(
        c,
        'NOT_SUPPORTED',
        error instanceof Error ? error.message : 'This account has no readable allowance.',
        {
          provider: connection.providerId,
        },
      );
    }
  });

  void config;
}
