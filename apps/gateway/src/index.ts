import { randomBytes } from 'node:crypto';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { serve } from '@hono/node-server';
import { CredentialVault, createApiKey, listApiKeys } from '@omnihilbras/core';
import { loadOrCreateKeyfile } from '@omnihilbras/crypto';
import {
  createAdapterFor,
  createProviderRegistry,
  MapModelRouter,
  type ProviderRegistry,
} from '@omnihilbras/providers';
import { closeDatabase, migrate, openDatabase } from '@omnihilbras/state';
import { createApp } from './app.ts';
import { BackupScheduler } from './backup/scheduler.ts';
import { VERSION } from './config.ts';
import { repriceUsageCosts } from './cost-backfill.ts';
import { splitCustomProviders } from './custom-providers.ts';
import { repairConnectionEndpoints } from './endpoint-repair.ts';
import { configureInboundTimeouts, type TimeoutServer } from './http-timeouts.ts';
import { importLegacyJson, quarantineLegacyState } from './legacy-import.ts';
import { McpRuntime } from './mcp.ts';
import { loadModelsDevCache, modelsDevCacheStale, refreshModelsDev } from './model-prices.ts';
import { ensureDefaultVirtualModel } from './virtual-models.ts';

function dataDir(): string {
  if (process.env.OMNIHILBRAS_DATA_DIR) return process.env.OMNIHILBRAS_DATA_DIR;
  const configHome = process.env.XDG_CONFIG_HOME ?? join(homedir(), '.config');
  return join(configHome, 'omnihilbras');
}

function ensureDataDir(): string {
  const dir = dataDir();
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  return dir;
}

function publishDashboardToken(dir: string, port: number, token: string): void {
  for (const name of [`dashboard-token-${port}`, 'dashboard-token']) {
    const file = join(dir, name);
    writeFileSync(file, `${token}\n`, { mode: 0o600 });
    chmodSync(file, 0o600);
  }
}

function bootstrapOwnerKey(dir: string, db: ReturnType<typeof openDatabase>): string | undefined {
  if (listApiKeys(db).length > 0) return undefined;
  const created = createApiKey(db, { name: 'bootstrap-owner', role: 'owner' });
  const file = join(dir, 'bootstrap-key.txt');
  writeFileSync(file, `${created.secret}\n`, { mode: 0o600 });
  chmodSync(file, 0o600);
  return file;
}

function buildRouter(registry: ProviderRegistry): MapModelRouter | undefined {
  const baseUrl = process.env.OMNIHILBRAS_PROVIDER_URL;
  // In the normal path the router is built from saved connections inside `createApp`, which also
  // reprices the ledger once. Building it here too ran the same work twice on every boot.
  if (!baseUrl) return undefined;
  const router = new MapModelRouter();
  const providerId = process.env.OMNIHILBRAS_PROVIDER_ID ?? 'openai-compatible';
  const route = {
    providerId,
    baseUrl,
    adapter: createAdapterFor(process.env.OMNIHILBRAS_PROVIDER_WIRE),
    ...(process.env.OMNIHILBRAS_PROVIDER_KEY ? { apiKey: process.env.OMNIHILBRAS_PROVIDER_KEY } : {}),
  };
  const model = process.env.OMNIHILBRAS_MODEL;
  if (model) {
    router.set(model, {
      ...route,
      upstreamModel: process.env.OMNIHILBRAS_UPSTREAM_MODEL ?? model,
    });
  } else {
    router.set('*', route);
  }
  return router;
}

const dir = ensureDataDir();
/**
 * Startup timing for the desktop shell and the CLI (`OMNIHILBRAS_STARTUP_TRACE=1`).
 *
 * The gateway is the long pole in a desktop launch: the window is local files, but every page's data
 * waits for `/health`. Per-step marks make a regression visible instead of a vague "slow to connect".
 */
const bootStartedAt = Date.now();
function bootMark(step: string): void {
  if (process.env.OMNIHILBRAS_STARTUP_TRACE === '1') {
    console.log(`BOOT ${step} ${Date.now() - bootStartedAt}ms`);
  }
}
// A 4.x state.db uses a different schema and no PRAGMA user_version. Move it aside before v5's
// migration 1 sees its `settings` table; the JSON stores are imported below.
const legacyBackup = quarantineLegacyState(dir);
if (legacyBackup) console.log(`Migration  legacy 4.x state moved to ${legacyBackup}`);
bootMark('quarantine');
const dbPath = join(dir, 'state.db');
const db = openDatabase(dbPath);
migrate(db);
// The built-in oh/auto exists from first boot, disabled until a brain and a specialist are chosen.
if (ensureDefaultVirtualModel(db)) console.log('Virtual  seeded built-in models (disabled until configured)');
bootMark('database');
// Yesterday's public price list is enough to reprice before the network is consulted.
loadModelsDevCache(dir);
chmodSync(dbPath, 0o600);
bootMark('prices-cache');

const keyfile = loadOrCreateKeyfile(join(dir, 'kek'));
const vault = new CredentialVault(keyfile.key, 'local');
bootMark('keyfile');
const registry = createProviderRegistry();
bootMark('registry');
try {
  const imported = importLegacyJson({ db, dir, vault, registry, force: Boolean(legacyBackup) });
  if (imported.skipped) {
    if (legacyBackup) console.log(`Migration  legacy JSON skipped: ${imported.skipped}`);
  } else {
    console.log(
      `Migration  imported ${imported.connections} connections, ${imported.keys} keys, ${imported.usage} usage rows`,
    );
  }
} catch (error) {
  // The JSON stays untouched and the marker is not written, so the next start retries; the gateway
  // still serves rather than leaving the desktop stuck at "the gateway process exited".
  console.error(`Migration  legacy import failed: ${error instanceof Error ? error.message : String(error)}`);
}
const bootstrapKeyPath = bootstrapOwnerKey(dir, db);
/**
 * One custom endpoint is one provider.
 *
 * Rows saved before this ran under the generic `openai-compatible` id; splitting them by endpoint
 * keeps the operator's two endpoints as two providers instead of two accounts of one. Idempotent,
 * so it runs on every boot (a backup imported elsewhere brings derived ids without a manifest).
 */
const splitCustom = splitCustomProviders(db, registry);
if (splitCustom > 0) {
  console.log(`Providers  ${splitCustom} custom connection${splitCustom === 1 ? '' : 's'} split by endpoint`);
}
const dashboardToken = process.env.OMNIHILBRAS_DASHBOARD_TOKEN ?? randomBytes(32).toString('base64url');
const requireApiKey = process.env.OMNIHILBRAS_REQUIRE_API_KEY !== '0';
// Runs on every boot because it is idempotent: only rows still carrying a v4 site origin change.
const repairedEndpoints = repairConnectionEndpoints(db, registry);
if (repairedEndpoints > 0) {
  console.log(
    `Migration  repaired ${repairedEndpoints} connection endpoint${repairedEndpoints === 1 ? '' : 's'} against their provider's API base`,
  );
}
const router = buildRouter(registry);
// With an explicit OMNIHILBRAS_PROVIDER_URL, createApp does not build a connection router and does
// not reprice; the default path reprices inside createApp's initial build, so only this path pays here.
if (router) repriceUsageCosts(db);
const mcp = new McpRuntime(db, vault);
bootMark('router');
const port = Number(process.env.OMNIHILBRAS_PORT ?? 20138);
const hostname = process.env.OMNIHILBRAS_HOST ?? '127.0.0.1';
const app = createApp(
  { allowAnyHost: process.env.OMNIHILBRAS_ALLOW_ANY_HOST === '1' },
  { db, vault, requireApiKey, dashboardToken, router, registry, mcp, dataDir: dir },
);
bootMark('app');

const server = serve({ fetch: app.fetch, hostname, port }, (info) => {
  bootMark('listen');
  publishDashboardToken(dir, info.port, dashboardToken);
  console.log(`OmniHilbras gateway ${VERSION}`);
  console.log(`Gateway  http://${hostname}:${info.port}`);
  console.log(`Data     ${dir}`);
  console.log(`Token    ${join(dir, `dashboard-token-${info.port}`)} (${dashboardToken.length} chars)`);
  if (bootstrapKeyPath) console.log(`Key      ${bootstrapKeyPath} (owner, shown once)`);
  if (!requireApiKey) console.log('Auth     disabled (OMNIHILBRAS_REQUIRE_API_KEY=0)');
});

// Scheduled local backups: the timer reads the schedule record each minute and writes when due.
const backupScheduler = new BackupScheduler({
  db,
  vault,
  version: VERSION,
  dataDir: dir,
  onRun: (outcome) => {
    if (outcome.ok) console.log(`Backup   wrote ${outcome.file ?? 'backup'} (scheduled)`);
    else console.log(`Backup   scheduled run failed: ${outcome.message ?? 'unknown error'}`);
  },
});
backupScheduler.start();

// `serve` types its result as the HTTP/1.1-or-HTTP/2 union; this server is the HTTP/1.1 one.
configureInboundTimeouts(server as unknown as TimeoutServer);

server.on('error', (error: NodeJS.ErrnoException) => {
  if (error.code === 'EADDRINUSE') {
    console.error(`Port ${port} on ${hostname} is already in use. Set OMNIHILBRAS_PORT or stop the other gateway.`);
  } else {
    console.error(error);
  }
  process.exit(1);
});

// The catalog is filled in the background: a slow or blocked models.dev never delays the gateway.
if (modelsDevCacheStale()) {
  void refreshModelsDev(dir).then((updated) => {
    if (updated) repriceUsageCosts(db);
  });
}

function shutdown(signal: string): void {
  console.log(`\n${signal}: stopping gateway`);
  backupScheduler.stop();
  server.close(() => {
    mcp.close();
    closeDatabase(db);
    process.exit(0);
  });
  setTimeout(() => {
    mcp.close();
    process.exit(0);
  }, 5000).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
