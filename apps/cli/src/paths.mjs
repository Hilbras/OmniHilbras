import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export function dataDir() {
  if (process.env.OMNIHILBRAS_DATA_DIR) return process.env.OMNIHILBRAS_DATA_DIR;
  const base = process.env.XDG_CONFIG_HOME ?? join(homedir(), '.config');
  return join(base, 'omnihilbras');
}

export function pidFile(dir = dataDir()) {
  return join(dir, 'gateway.pid');
}

export function logFile(dir = dataDir()) {
  return join(dir, 'gateway.log');
}

export function tokenFile(dir = dataDir()) {
  return join(dir, 'dashboard-token');
}

export function resolveGatewayEntry() {
  if (process.env.OMNIHILBRAS_GATEWAY_ENTRY) return process.env.OMNIHILBRAS_GATEWAY_ENTRY;
  const bundled = new URL('../server/gateway.mjs', import.meta.url);
  if (existsSync(bundled)) return bundled.pathname;
  return new URL('../../gateway/src/index.ts', import.meta.url).pathname;
}

export function readPid(dir = dataDir()) {
  try {
    return JSON.parse(readFileSync(pidFile(dir), 'utf8'));
  } catch {
    return undefined;
  }
}
