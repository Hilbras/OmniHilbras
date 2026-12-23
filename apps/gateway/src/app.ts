import { randomUUID } from 'node:crypto';
import { cpus, freemem, loadavg, uptime as osUptime, totalmem } from 'node:os';
import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi';
import { CONCRETE_ROUTE_PATHS, errorEnvelope, ROUTE_PREFIXES } from '@omnihilbras/contract';
import { type CredentialVault, listConnections } from '@omnihilbras/core';
import { MapModelRouter, type ModelRouter, type ProviderRegistry } from '@omnihilbras/providers';
import type { Database } from '@omnihilbras/state';
import { authMiddleware } from './auth.ts';
import { defaultConfig, type GatewayConfig, LOOPBACK_HOSTS } from './config.ts';
import type { AppEnv } from './context.ts';
import { repriceUsageCosts } from './cost-backfill.ts';
import { McpRuntime } from './mcp.ts';
import { OAuthSessionStore } from './oauth-sessions.ts';
import { buildRouterFromConnections } from './router.ts';
import { registerChatRoutes } from './routes/chat.ts';
import { registerCompatRoutes } from './routes/compat.ts';
import { registerConnectionRoutes } from './routes/connections.ts';
import { registerKeyRoutes } from './routes/keys.ts';
import { registerManagementRoutes } from './routes/management.ts';
import { registerMessageRoutes } from './routes/messages.ts';
import { registerOAuthRoutes } from './routes/oauth.ts';
import { registerPipelineRoutes } from './routes/pipeline.ts';
import { registerProviderRoutes } from './routes/providers.ts';
import { registerResourceRoutes } from './routes/resources.ts';
import { registerResponseRoutes } from './routes/responses.ts';
import { registerUsageRoutes } from './routes/usage.ts';
import { tokenSaverMetrics } from './token-saver.ts';
import { requireApiKeyEnabled } from './v4.ts';

const STARTED_AT = Date.now();
const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

const healthResponseSchema = z.object({
  service: z.literal('omnihilbras-gateway'),
  build: z.object({ version: z.string(), commit: z.string().optional() }),
  status: z.enum(['ok', 'degraded']),
  uptimeMs: z.number().nonnegative(),
  /** The v4 shell's health shape. A provider's own check lives at `/v1/health/:providerId`. */
  checkedAt: z.string().optional(),
  providers: z
    .array(
      z.object({
        providerId: z.string(),
        status: z.enum(['healthy', 'degraded', 'unavailable']),
        verified: z.enum(['credential', 'inference']),
        latencyMs: z.number().optional(),
        message: z.string().optional(),
        checkedAt: z.string(),
      }),
    )
    .optional(),
});

const healthRoute = createRoute({
  method: 'get',
  path: '/health',
  responses: {
    200: {
      description: 'Gateway health',
      content: { 'application/json': { schema: healthResponseSchema } },
    },
  },
});

export interface AppDependencies {
  db?: Database;
  vault?: CredentialVault;
  requireApiKey?: boolean;
  dashboardToken?: string;
  router?: ModelRouter;
  registry?: ProviderRegistry;
  /** The gateway's state directory, shown by the dashboard so two workspaces cannot be confused. */
  dataDir?: string;
  /** Caller-owned outbound MCP runtime; the owner closes it so stdio children do not outlive the gateway. */
  mcp?: McpRuntime;
}

/**
 * The dashboard's provider health summary, from what each connection already recorded.
 *
 * This is deliberately a read: the page needs an answer in milliseconds, and a live probe of every
 * provider would make opening Providers wait on twenty networks. Test all calls
 * `/v1/connections/probe-all` for live results.
 */
function storedProviderHealth(db: Database | undefined, registry: ProviderRegistry | undefined) {
  if (!db || !registry) return [];
  const best = new Map<string, { checkedAt: string; latencyMs?: number; models: number }>();
  /**
   * Read only the probe fields with SQLite's JSON functions. `listConnections` parses every
   * connection's opaque `data` in JS — a full catalog is large, and this runs on every `/health`
   * poll, so the summary was paying for megabytes it never looked at.
   */
  try {
    const rows = db
      .prepare(
        `SELECT provider_id,
                json_extract(data, '$.probe.verifiedAt') AS verified_at,
                json_extract(data, '$.probe.latencyMs') AS latency_ms,
                json_array_length(json_extract(data, '$.probe.models')) AS models
           FROM connections
          WHERE enabled = 1
            AND json_extract(data, '$.probe.verifiedAt') IS NOT NULL`,
      )
      .all() as unknown as Array<{
      provider_id: string;
      verified_at: string;
      latency_ms: number | null;
      models: number | null;
    }>;
    for (const row of rows) {
      if (!registry.get(row.provider_id)) continue;
      const previous = best.get(row.provider_id);
      if (previous === undefined || row.verified_at > previous.checkedAt) {
        best.set(row.provider_id, {
          checkedAt: row.verified_at,
          ...(typeof row.latency_ms === 'number' ? { latencyMs: row.latency_ms } : {}),
          models: Number(row.models ?? 0),
        });
      }
    }
  } catch {
    // A SQLite build without JSON1 still answers, at the cost of parsing each row.
    for (const connection of listConnections(db)) {
      if (!connection.enabled || !registry.get(connection.providerId)) continue;
      const probe = (connection as { probe?: { verifiedAt?: string; latencyMs?: number; models?: string[] } }).probe;
      if (typeof probe?.verifiedAt !== 'string') continue;
      const previous = best.get(connection.providerId);
      if (previous === undefined || probe.verifiedAt > previous.checkedAt) {
        best.set(connection.providerId, {
          checkedAt: probe.verifiedAt,
          ...(typeof probe.latencyMs === 'number' ? { latencyMs: probe.latencyMs } : {}),
          models: probe.models?.length ?? 0,
        });
      }
    }
  }
  return [...best.entries()].map(([providerId, entry]) => ({
    providerId,
    status: 'healthy' as const,
    verified: 'credential' as const,
    ...(entry.latencyMs === undefined ? {} : { latencyMs: entry.latencyMs }),
    message: `Credential accepted · ${entry.models} models`,
    checkedAt: entry.checkedAt,
  }));
}

export function createApp(overrides: Partial<GatewayConfig> = {}, dependencies: AppDependencies = {}) {
  const config = defaultConfig(overrides);
  const app = new OpenAPIHono<AppEnv>();

  /**
   * The routes are built from saved connections and rebuilt after every change.
   *
   * The router used to be built once at startup, so a key saved from the dashboard had no route and
   * its model tests answered "No provider is configured" until the process restarted. The instance
   * the chat routes hold is updated in place (`replaceWith`), so no request can hold a stale map.
   * An explicit `OMNIHILBRAS_PROVIDER_URL` route wins and disables the rebuild.
   */
  const router: ModelRouter = dependencies.router ?? new MapModelRouter();
  const rebuildRouter = (): void => {
    if (process.env.OMNIHILBRAS_PROVIDER_URL || !dependencies.db || !dependencies.vault || !dependencies.registry) {
      return;
    }
    if (!(router instanceof MapModelRouter)) return;
    router.replaceWith(
      buildRouterFromConnections(dependencies.db, dependencies.vault, dependencies.registry, rebuildRouter),
    );
    // A refreshed catalog changes what past requests would cost, so the ledger follows the router.
    repriceUsageCosts(dependencies.db);
  };
  rebuildRouter();

  app.use('*', async (c, next) => {
    const requestId = c.req.header('x-request-id') ?? randomUUID();
    c.header('x-request-id', requestId);
    c.set('requestId', requestId);
    // External correlation ids are not guaranteed unique. Keep a separate internal id for the
    // usage table (request_id is unique and intentionally first-row-wins for idempotent writes).
    c.set('internalRequestId', randomUUID());
    await next();
  });

  app.use('*', async (c, next) => {
    if (config.allowAnyHost) {
      await next();
      return;
    }
    const hostname = new URL(c.req.url).hostname;
    if (!LOOPBACK_HOSTS.has(hostname)) {
      return c.json(errorEnvelope('MISDIRECTED_REQUEST', 'This gateway only answers on a loopback host name.'), 421);
    }
    await next();
  });

  app.use('*', async (c, next) => {
    const origin = c.req.header('origin');
    const allowed = origin !== undefined && config.allowedOrigins.includes(origin);
    if (origin && allowed) {
      c.header('access-control-allow-origin', origin);
      c.header('vary', 'Origin');
      c.header('access-control-allow-methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
      // The desktop bridge runs on app://omnihilbras and cross-origin fetches the gateway, so a
      // custom request header needs an explicit allow entry or Chromium blocks the request at
      // preflight. Model Test and Playground send these selection/routing headers.
      c.header(
        'access-control-allow-headers',
        'authorization,content-type,x-request-id,x-omnihilbras-dashboard-token,x-omnihilbras-provider,x-omnihilbras-connection,x-omnihilbras-phase,x-omnihilbras-conversation-id,x-omnihilbras-token-saver',
      );
      c.header('access-control-max-age', '600');
    }
    if (c.req.method === 'OPTIONS') {
      if (origin && !allowed) {
        return c.json(errorEnvelope('FORBIDDEN', 'The request Origin is not allowlisted.'), 403);
      }
      return c.body(null, 204);
    }
    if (MUTATING_METHODS.has(c.req.method) && origin && !allowed) {
      return c.json(errorEnvelope('FORBIDDEN', 'The request Origin is not allowlisted.'), 403);
    }
    await next();
  });

  /**
   * Refuse browser cross-site requests that carry no Origin.
   *
   * Mutations from a foreign Origin are already refused by the allowlist below. This closes the
   * remaining browser shape — a cross-site GET (`<img>`, `<script>`, navigation) that reaches a
   * read route with side effects, such as a forced provider probe, without an Origin header.
   * Non-browser clients do not send `Sec-Fetch-Site`, so API and CLI traffic is unaffected.
   */
  app.use('*', async (c, next) => {
    const site = c.req.header('sec-fetch-site');
    if ((site === 'cross-site' || site === 'same-site') && c.req.header('origin') === undefined) {
      return c.json(errorEnvelope('FORBIDDEN', 'Cross-site requests are not accepted.'), 403);
    }
    await next();
  });

  /**
   * The middleware is mounted whenever there is a database: whether it enforces is decided per
   * request, so the dashboard's auth switch can take effect without a restart. The dependency flag
   * stays the launch default and a test can turn enforcement off; the stored setting can only add
   * enforcement, never silently remove it (a UI toggle must not open a gateway that was started
   * locked).
   */
  if (dependencies.db) {
    const database = dependencies.db;
    app.use(
      '*',
      authMiddleware({
        db: database,
        dashboardToken: dependencies.dashboardToken,
        require: () => dependencies.requireApiKey === true || requireApiKeyEnabled(database),
      }),
    );
  }

  app.openapi(healthRoute, (c) => {
    // A status poll needs build and uptime only. `?light=1` skips the provider summary, so a
    // dashboard tab polling every four seconds does not scan the connection table each time.
    const light = c.req.query('light') === '1';
    return c.json(
      {
        service: 'omnihilbras-gateway' as const,
        build: { version: config.version },
        status: 'ok' as const,
        uptimeMs: Date.now() - STARTED_AT,
        checkedAt: new Date().toISOString(),
        ...(light ? {} : { providers: storedProviderHealth(dependencies.db, dependencies.registry) }),
      },
      200,
    );
  });

  app.get('/', (c) => {
    const wantsHtml = (c.req.header('accept') ?? '').includes('text/html');
    if (wantsHtml) {
      return c.html(
        `<!doctype html><meta charset="utf-8"><title>OmniHilbras gateway</title>` +
          `<body style="font:14px system-ui;padding:2rem;max-width:44rem;margin:auto">` +
          `<h1 style="font-size:1.1rem">OmniHilbras gateway is running</h1>` +
          `<p>Build <code>${config.version}</code>. This port is the API, not the dashboard.</p>` +
          `<p>Endpoints: <a href="/health">/health</a>, <code>/v1/models</code>, <code>/v1/chat/completions</code>.</p></body>`,
      );
    }
    return c.json({
      service: 'omnihilbras-gateway',
      build: { version: config.version },
      endpoints: { health: '/health', models: '/v1/models', chat: '/v1/chat/completions' },
    });
  });

  app.get('/metrics', (c) => {
    const body = [
      '# HELP omnihilbras_up Gateway liveness.',
      '# TYPE omnihilbras_up gauge',
      'omnihilbras_up 1',
      '# HELP omnihilbras_uptime_seconds Seconds since process start.',
      '# TYPE omnihilbras_uptime_seconds gauge',
      `omnihilbras_uptime_seconds ${((Date.now() - STARTED_AT) / 1000).toFixed(3)}`,
      '# HELP omnihilbras_build_info Build information.',
      '# TYPE omnihilbras_build_info gauge',
      `omnihilbras_build_info{version="${config.version}"} 1`,
      ...tokenSaverMetrics().split('\n').filter(Boolean),
      '',
    ].join('\n');
    return c.text(body, 200, { 'content-type': 'text/plain; version=0.0.4; charset=utf-8' });
  });

  /**
   * What this process is, for the dashboard's Servers page.
   *
   * Counts come from the same database the routes read, so the page cannot show a number that was true
   * in another process. No filesystem paths or credentials are exposed.
   */
  app.get('/v1/system', (c) => {
    const db = dependencies.db;
    const count = (table: string): number | null => {
      if (!db) return null;
      const row = db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as unknown as { n: number } | undefined;
      return row ? Number(row.n) : null;
    };
    const memory = process.memoryUsage();
    const total = totalmem();
    const free = freemem();
    const used = total - free;
    const load = loadavg();
    const processorCount = cpus().length;
    return c.json({
      service: 'omnihilbras-gateway',
      build: { version: config.version },
      startedAt: new Date(STARTED_AT).toISOString(),
      uptimeMs: Date.now() - STARTED_AT,
      // The v4 Servers page's host sample. `os.loadavg()` is the machine's, not this process's.
      sampledAt: new Date().toISOString(),
      cpu: {
        percent: Math.min(100, Math.round(((load[0] ?? 0) / Math.max(1, processorCount)) * 100)),
        cores: processorCount,
        loadAverage: [load[0] ?? 0, load[1] ?? 0, load[2] ?? 0] as [number, number, number],
      },
      memory: {
        rssBytes: memory.rss,
        heapUsedBytes: memory.heapUsed,
        totalBytes: total,
        usedBytes: used,
        freeBytes: free,
        percent: Math.round((used / Math.max(1, total)) * 100),
      },
      uptimeSeconds: Math.round(osUptime()),
      endpoint: {
        host: config.listen.host,
        port: config.listen.port,
        baseUrl: `http://${config.listen.host}:${config.listen.port}`,
      },
      pid: process.pid,
      runtime: { node: process.version, platform: process.platform, arch: process.arch },
      counts: {
        providers: dependencies.registry?.list().length ?? null,
        connections: count('connections'),
        keys: count('api_keys'),
        usageRows: count('usage'),
      },
    });
  });

  app.get('/v1/openapi', (c) =>
    c.json({
      openapi: '3.1.0',
      info: { title: 'OmniHilbras Gateway', version: config.version },
      paths: Object.fromEntries(
        [...CONCRETE_ROUTE_PATHS, ...ROUTE_PREFIXES].map((path) => [path, { 'x-omnihilbras-served': true }]),
      ),
    }),
  );

  if (dependencies.db) {
    const mcp = dependencies.mcp ?? new McpRuntime(dependencies.db, dependencies.vault);
    registerKeyRoutes(app, dependencies.db);
    registerConnectionRoutes(app, dependencies.db, dependencies.vault, dependencies.registry, rebuildRouter);
    registerUsageRoutes(app, dependencies.db);
    registerChatRoutes(app, dependencies.db, router, mcp, dependencies.registry);
    registerMessageRoutes(app, dependencies.db, router, mcp);
    registerResponseRoutes(app, dependencies.db, router, mcp);
    registerProviderRoutes(app, dependencies.registry);
    registerResourceRoutes(app, dependencies.db, mcp, dependencies.vault);
    registerPipelineRoutes(app, dependencies.db, dependencies.vault);
    registerManagementRoutes(app, dependencies.db, dependencies.registry, config, router);
    registerOAuthRoutes(
      app,
      dependencies.db,
      dependencies.vault,
      dependencies.registry,
      new OAuthSessionStore(),
      rebuildRouter,
    );
    registerCompatRoutes(
      app,
      dependencies.db,
      dependencies.vault,
      dependencies.registry,
      config,
      rebuildRouter,
      dependencies.dataDir,
    );
  }

  app.notFound((c) => c.json(errorEnvelope('NOT_FOUND', 'The requested route does not exist.'), 404));

  app.onError((error, c) => {
    if (config.logErrors) console.error(error);
    return c.json(
      errorEnvelope('INTERNAL_ERROR', 'The gateway encountered an unexpected error.', {
        requestId: c.get('requestId'),
      }),
      500,
    );
  });

  return app;
}
