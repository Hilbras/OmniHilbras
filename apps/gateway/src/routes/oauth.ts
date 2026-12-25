import type { OpenAPIHono } from '@hono/zod-openapi';
import type { CredentialVault } from '@omnihilbras/core';
import type { ProviderRegistry } from '@omnihilbras/providers';
import type { Database } from '@omnihilbras/state';
import type { AppEnv } from '../context.ts';
import type { OAuthSessionStore } from '../oauth-sessions.ts';
import { registerCodexRoutes } from './oauth/codex.ts';
import { registerDescriptorRoutes } from './oauth/descriptors.ts';
import { registerKilocodeRoutes } from './oauth/kilocode.ts';
import { registerKiroRoutes } from './oauth/kiro.ts';
import { registerNousRoutes } from './oauth/nous.ts';
import { type OAuthDeps, oauthHelpers } from './oauth/shared.ts';
import { registerZcodeRoutes } from './oauth/zcode.ts';

/**
 * The sign-in surface. Each provider flow lives in `./oauth/*.ts`; this file only builds the shared
 * helpers and wires every flow to the gateway. Unknown `/v1/oauth/*` paths answer a named
 * `NOT_SUPPORTED` so a card whose flow has not been built says so instead of a 404.
 */
export function registerOAuthRoutes(
  app: OpenAPIHono<AppEnv>,
  db: Database,
  vault: CredentialVault | undefined,
  registry: ProviderRegistry | undefined,
  sessions: OAuthSessionStore,
  onChanged?: () => void,
): void {
  const helpers = oauthHelpers(db, vault, registry, sessions, onChanged);
  const deps: OAuthDeps = { app, db, vault, registry, sessions, onChanged, ...helpers };
  registerKilocodeRoutes(deps);
  registerKiroRoutes(deps);
  registerNousRoutes(deps);
  registerCodexRoutes(deps);
  registerZcodeRoutes(deps);
  registerDescriptorRoutes(deps);
}
