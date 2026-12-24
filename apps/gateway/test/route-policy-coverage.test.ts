import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CredentialVault, createApiKey } from '@omnihilbras/core';
import { createProviderRegistry } from '@omnihilbras/providers';
import { closeDatabase, migrate, openDatabase } from '@omnihilbras/state';
import { createApp } from '../src/app.ts';
import { PUBLIC_PATHS, ROUTE_POLICY } from '../src/auth.ts';

/**
 * Every registered route must be classified in ROUTE_POLICY (or be a public path).
 *
 * The 2026-12-24 audit found that operator keys were owner-equivalent on every control-plane route
 * because authorization was a viewer-only denylist. The policy table is now an allowlist with an
 * owner-only default; this test makes sure a new route cannot silently skip classification.
 */

function registeredRoutes() {
  const db = openDatabase(':memory:');
  migrate(db);
  try {
    const vault = new CredentialVault(Buffer.alloc(32, 7), 'k1');
    createApiKey(db, { name: 'owner', role: 'owner' });
    const app = createApp(
      { logErrors: false },
      { db, vault, registry: createProviderRegistry(), requireApiKey: true, dashboardToken: 'dash' },
    );
    // Hono exposes its registered entries as `routes` (method + path).
    const routes = (app as unknown as { routes: Array<{ method: string; path: string }> }).routes;
    return routes
      .filter((route) => route.method !== 'ALL' || !route.path.endsWith('*'))
      .map((route) => `${route.method} ${route.path}`);
  } finally {
    closeDatabase(db);
  }
}

function classified(method: string, path: string): boolean {
  return ROUTE_POLICY.some((entry) => {
    if (entry.method !== 'ALL' && entry.method !== method) return false;
    if (entry.path === path) return true;
    if (entry.path.endsWith('/*')) {
      const prefix = entry.path.slice(0, -1); // keep trailing slash
      return path.startsWith(prefix);
    }
    // `:param` pattern match
    const parts = entry.path.split('/');
    const actual = path.split('/');
    if (parts.length !== actual.length) return false;
    return parts.every((part, index) => part.startsWith(':') || part === actual[index]);
  });
}

describe('route policy coverage', () => {
  it('classifies every registered non-public route', () => {
    const unclassified: string[] = [];
    for (const route of new Set(registeredRoutes())) {
      const [method = '', path = ''] = route.split(' ');
      if (PUBLIC_PATHS.has(path)) continue;
      if (!classified(method, path)) unclassified.push(route);
    }
    assert.deepEqual(
      unclassified,
      [],
      `unclassified routes (would be owner-only by default): ${unclassified.join(', ')}`,
    );
  });
});
