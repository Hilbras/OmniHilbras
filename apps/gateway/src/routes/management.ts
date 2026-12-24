import type { OpenAPIHono } from '@hono/zod-openapi';
import { settingsSchema, usageQuerySchema } from '@omnihilbras/contract';
import { connectionModelIds, listConnections, listUsage, nowIso } from '@omnihilbras/core';
import type { ModelRouter, ProviderRegistry } from '@omnihilbras/providers';
import type { Database } from '@omnihilbras/state';
import { streamSSE } from 'hono/streaming';
import type { GatewayConfig } from '../config.ts';
import type { AppEnv } from '../context.ts';
import { fail, readJson, readQuery, requireOwner } from '../http.ts';
import { resetTokenSaverSessions, resolveTokenSaverConfig, validateTokenSaverConfig } from '../token-saver.ts';
import { DEFAULT_RESILIENCE, isKeylessManifest, readJsonSetting, v4Settings } from '../v4.ts';

interface SettingRow {
  key: string;
  value: string;
  updated_at: string;
}

export function registerManagementRoutes(
  app: OpenAPIHono<AppEnv>,
  db: Database,
  registry: ProviderRegistry | undefined,
  config: GatewayConfig,
  router?: ModelRouter,
): void {
  app.get('/v1/settings', (c) => {
    const denied = requireOwner(c);
    if (denied) return denied;
    const rows = db
      .prepare('SELECT key, value, updated_at FROM settings ORDER BY key')
      .all() as unknown as SettingRow[];
    const stored = Object.fromEntries(
      rows.map((row) => {
        try {
          return [row.key, JSON.parse(row.value)];
        } catch {
          return [row.key, row.value];
        }
      }),
    );
    // The v4 settings page reads the resolved process configuration; stored values override it so
    // `requireApiKey` and the rest keep their operator-set state. v5's own readers use `settings`.
    const settings = { ...v4Settings(config, resolveTokenSaverConfig(db)), ...stored };
    return c.json({
      settings,
      stored,
      tokenSaver: resolveTokenSaverConfig(db),
      requireApiKey: stored.requireApiKey ?? null,
    });
  });

  /**
   * Keys a generic settings write may store. The schema used to be `.catchall(z.unknown())`, so
   * any name could be written into the settings table; only the declared settings (plus the
   * validated token-saver config) belong there.
   */
  const WRITABLE_SETTINGS = new Set([
    'gatewayPort',
    'dashboardPort',
    'requireApiKey',
    'theme',
    'reduceMotion',
    'logRequests',
    'retention',
    'tokenSaver',
  ]);

  app.put('/v1/settings', async (c) => {
    const denied = requireOwner(c);
    if (denied) return denied;
    const parsed = await readJson(c, settingsSchema);
    if (!parsed.ok) return parsed.response;
    const unknown = Object.keys(parsed.value).filter(
      (key) => parsed.value[key] !== undefined && !WRITABLE_SETTINGS.has(key),
    );
    if (unknown.length > 0) {
      return fail(c, 'INVALID_REQUEST', `Unknown setting: ${unknown.join(', ')}.`);
    }
    const now = nowIso();
    for (const [key, raw] of Object.entries(parsed.value)) {
      if (raw === undefined) continue;
      // A stored saver config is validated by the same clamp/merge the request path uses, so a
      // hand-written value cannot make the gateway emit an out-of-range ratio or a non-loopback URL.
      const value = key === 'tokenSaver' ? validateTokenSaverConfig(raw) : raw;
      if (value === undefined) return fail(c, 'INVALID_REQUEST', 'The tokenSaver settings object is not valid.');
      // A saved config must apply to the next request, not after the current session's prefix expires.
      if (key === 'tokenSaver') resetTokenSaverSessions();
      db.prepare('INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES (?, ?, ?)').run(
        key,
        JSON.stringify(value),
        now,
      );
    }
    const restartKeys = ['requireApiKey', 'gatewayPort', 'dashboardPort'];
    return c.json({
      ok: true,
      saved: Object.keys(parsed.value).filter((key) => parsed.value[key] !== undefined),
      appliesAfterRestart: restartKeys.some((key) => parsed.value[key] !== undefined),
    });
  });

  /**
   * The token-saver configuration on its own route (owner only). The dashboard calls this; the
   * generic settings route also still accepts `tokenSaver` for older clients.
   */
  app.put('/v1/settings/token-saver', async (c) => {
    const denied = requireOwner(c);
    if (denied) return denied;
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return fail(c, 'INVALID_REQUEST', 'The request body must be valid JSON.');
    }
    const raw =
      body && typeof body === 'object' && !Array.isArray(body) && 'tokenSaver' in body
        ? (body as { tokenSaver: unknown }).tokenSaver
        : body;
    const value = validateTokenSaverConfig(raw);
    if (value === undefined) return fail(c, 'INVALID_REQUEST', 'The tokenSaver settings object is not valid.');
    resetTokenSaverSessions();
    db.prepare('INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES (?, ?, ?)').run(
      'tokenSaver',
      JSON.stringify(value),
      nowIso(),
    );
    return c.json({ ok: true, saved: ['tokenSaver'], appliesAfterRestart: false });
  });

  app.get('/v1/routing', (c) => {
    const denied = requireOwner(c);
    if (denied) return denied;
    const connections = listConnections(db);
    const data = connections.map((connection) => {
      const manifest = registry?.get(connection.providerId);
      return {
        id: connection.id,
        providerId: connection.providerId,
        provider: manifest?.name ?? connection.providerId,
        label: connection.label,
        authType: connection.authType,
        priority: connection.priority,
        enabled: connection.enabled,
        models: (() => {
          const ids = connectionModelIds(connection);
          return ids.length > 0 ? ids : (manifest?.models.map((model) => model.id) ?? []);
        })(),
      };
    });
    const v4Connections = connections.map((connection) => {
      const probe = (connection as unknown as { probe?: { verifiedAt?: string; latencyMs?: number } }).probe;
      const stats = db
        .prepare(
          `SELECT COUNT(CASE WHEN status < 400 THEN 1 END) AS successes,
                  COUNT(CASE WHEN status >= 400 THEN 1 END) AS failures,
                  MAX(latency_ms) AS last_latency,
                  MAX(at) AS last_at
           FROM usage WHERE connection_id = ?`,
        )
        .get(connection.id) as unknown as {
        successes: number;
        failures: number;
        last_latency: number | null;
        last_at: string | null;
      };
      const strategy = readJsonSetting<string | undefined>(db, `v4.strategy.${connection.providerId}`, undefined);
      // Measured request round trip first (`fastest` reads it); the probe's latency is a fallback.
      const measured = router?.latencyFor?.(connection.id);
      const latency =
        measured ??
        (typeof probe?.latencyMs === 'number' && probe.verifiedAt
          ? { latencyMs: probe.latencyMs, samples: 1, measuredAt: probe.verifiedAt }
          : undefined);
      return {
        connectionId: connection.id,
        providerId: connection.providerId,
        enabled: connection.enabled,
        hasCredential:
          typeof (connection as unknown as { credential?: string }).credential === 'string' ||
          isKeylessManifest(registry?.get(connection.providerId)),
        ...(latency ? { latency } : {}),
        resilience: {
          ...DEFAULT_RESILIENCE,
          ...(((connection as unknown as { resilience?: Record<string, unknown> }).resilience ?? {}) as Record<
            string,
            unknown
          >),
        },
        failures: Number(stats.failures),
        successes: Number(stats.successes),
        ejected: false,
        ...(stats.last_at ? { lastCheckedAt: stats.last_at } : {}),
        ...(typeof stats.last_latency === 'number' ? { lastLatencyMs: stats.last_latency } : {}),
        ...(strategy ? { strategy } : {}),
      };
    });
    const strategies = Object.fromEntries(
      connections
        .map((connection) => [
          connection.providerId,
          readJsonSetting<string | undefined>(db, `v4.strategy.${connection.providerId}`, undefined),
        ])
        .filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
    );
    return c.json({
      object: 'list' as const,
      data,
      providers: (registry?.list() ?? []).map((manifest) => ({
        id: manifest.id,
        name: manifest.name,
        group: manifest.group,
      })),
      // The v4 routing page's shape.
      failureThreshold: 3,
      strategies,
      capacityAdapter: {},
      connections: v4Connections,
    });
  });

  /**
   * The v4 dashboard's live feed. It polls the same usage table the Logs page reads and streams new
   * rows as server-sent events, so the old UI's failure notifications work against this gateway.
   * Rows that already existed when the stream opened are not replayed: the feed is "what happened next".
   */
  app.get('/v1/logs/stream', (c) =>
    streamSSE(c, async (stream) => {
      const watermark = db
        .prepare('SELECT COALESCE(MAX(at), ?) AS at FROM usage')
        .get(new Date(0).toISOString()) as unknown as { at: string };
      let cursor = watermark.at;
      let closed = false;
      stream.onAbort(() => {
        closed = true;
      });
      while (!closed) {
        const rows = db
          .prepare('SELECT * FROM usage WHERE at > ? ORDER BY at ASC LIMIT 50')
          .all(cursor) as unknown as Array<Record<string, unknown>>;
        for (const row of rows) {
          cursor = String(row.at);
          await stream.writeSSE({
            data: JSON.stringify({
              id: String(row.request_id),
              at: String(row.at),
              model: String(row.model ?? ''),
              ...(row.provider_id ? { providerId: String(row.provider_id) } : {}),
              ...(row.connection_id ? { connectionId: String(row.connection_id) } : {}),
              outcome: Number(row.status) >= 400 ? 'failure' : 'success',
              ...(row.status === 499 ? { outcome: 'cancelled' } : {}),
              attempts: 1,
              latencyMs: Number(row.latency_ms ?? 0),
              requestId: String(row.request_id),
            }),
          });
        }
        await stream.writeSSE({ data: '', event: 'ping' });
        await new Promise((resolve) => setTimeout(resolve, 2000));
      }
    }),
  );

  app.get('/v1/logs', (c) => {
    const parsed = readQuery(c, usageQuerySchema);
    if (!parsed.ok) return parsed.response;
    const data = listUsage(db, parsed.value).map((row) => ({
      ...row,
      level: row.status >= 400 ? 'error' : 'info',
    }));
    return c.json({ object: 'list' as const, data, nextCursor: null });
  });
}
