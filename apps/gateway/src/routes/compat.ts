import type { OpenAPIHono } from '@hono/zod-openapi';
import type { Connection } from '@omnihilbras/contract';
import type { CredentialVault } from '@omnihilbras/core';
import type { ProviderRegistry } from '@omnihilbras/providers';
import type { Database } from '@omnihilbras/state';
import type { GatewayConfig } from '../config.ts';
import type { AppEnv } from '../context.ts';
import { isKeylessManifest, v4Connection } from '../v4.ts';
import { registerBackupRoutes } from './compat/backup.ts';
import { registerConnectionRoutes } from './compat/connections.ts';
import { registerHealthRoutes } from './compat/health.ts';
import { registerInboundMcpRoutes } from './compat/mcp.ts';
import { registerModelCatalogRoutes } from './compat/model-catalog.ts';
import { registerOperatorRoutes } from './compat/operator.ts';
import { registerSettingsSpendRoutes } from './compat/settings-spend.ts';
import { registerSkillRoutes } from './compat/skills.ts';
import { registerSystemRoutes } from './compat/system.ts';
import { registerTokenSaverRoutes } from './compat/token-saver.ts';
import type { CompatDeps } from './compat/types.ts';
import { registerVirtualModelRoutes } from './compat/virtual-models.ts';

/**
 * The v4-compat surface: every route the lifted v4 dashboard calls that is not part of the
 * contracted v5 API. Each domain lives in `./compat/*.ts`; this file only wires them together.
 */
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
  const deps: CompatDeps = { app, db, vault, registry, config, onChanged, dataDir, toV4 };
  registerSystemRoutes(deps);
  registerHealthRoutes(deps);
  registerVirtualModelRoutes(deps);
  registerModelCatalogRoutes(deps);
  registerTokenSaverRoutes(deps);
  registerSkillRoutes(deps);
  registerInboundMcpRoutes(deps);
  registerOperatorRoutes(deps);
  registerSettingsSpendRoutes(deps);
  registerBackupRoutes(deps);
  registerConnectionRoutes(deps);
}
