import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

export function repoRoot() {
  return resolve(here, '../../..');
}

export function dashboardDir(options = {}) {
  if (options.packaged) return join(options.resourcesPath, 'dashboard');
  return join(repoRoot(), 'apps/dashboard/dist');
}

export function gatewayEntry(options = {}) {
  if (options.packaged) return join(options.resourcesPath, 'gateway/gateway.mjs');
  const bundled = join(repoRoot(), 'apps/cli/server/gateway.mjs');
  if (existsSync(bundled)) return bundled;
  return join(repoRoot(), 'apps/gateway/src/index.ts');
}

export function assetPath(name, options = {}) {
  if (options.packaged) return join(options.resourcesPath, 'assets', name);
  return join(here, '..', 'assets', name);
}
