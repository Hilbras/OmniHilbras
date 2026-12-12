#!/usr/bin/env node
/**
 * Extracts the v4 route inventory from OmniHilbras.old and writes/compares the
 * contract snapshot. The v4 tree is a reference input; the output is our own
 * committed contract data.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
// CI has no OmniHilbras.old checkout. The committed fixture is the same v4 source, so the gate
// recomputes the route surface everywhere instead of failing on a missing /mnt/sda3 path.
const fixturePath = join(root, 'tools/oracle/fixtures/route-contracts.ts');
const v4Root = process.env.OMNIHILBRAS_V4_ROOT;
const sourcePath = v4Root ? join(v4Root, 'Kernel/API/src/core/route-contracts.ts') : fixturePath;
const targetPath = join(root, 'packages/contract/src/surface.json');

function extractArray(source, name) {
  const pattern = new RegExp(`export const ${name}[^=]*=\\s*\\[([\\s\\S]*?)\\]\\s*as const`);
  const match = source.match(pattern);
  if (!match) throw new Error(`Could not find ${name} in ${sourcePath}`);
  return [...match[1].matchAll(/"([^"]+)"/g)].map((entry) => entry[1]);
}

function build() {
  if (!existsSync(sourcePath)) {
    throw new Error(`v4 route contract not found at ${sourcePath}. Set OMNIHILBRAS_V4_ROOT.`);
  }
  const source = readFileSync(sourcePath, 'utf8');
  const concretePaths = extractArray(source, 'CONCRETE_ROUTE_PATHS');
  const prefixes = extractArray(source, 'ROUTE_PREFIXES');
  const duplicates = [...concretePaths, ...prefixes].filter((value, index, all) => all.indexOf(value) !== index);
  if (duplicates.length > 0) throw new Error(`Duplicate route entries: ${[...new Set(duplicates)].join(', ')}`);
  return {
    source: 'OmniHilbras.old/Kernel/API/src/core/route-contracts.ts',
    concretePaths,
    prefixes,
  };
}

function serialize(surface) {
  return `${JSON.stringify(surface, null, 2)}\n`;
}

function digest(text) {
  return createHash('sha256').update(text).digest('hex').slice(0, 16);
}

const mode = process.argv.includes('--write') ? 'write' : process.argv.includes('--check') ? 'check' : 'print';
const surface = build();
const body = serialize(surface);
const counts = `${surface.concretePaths.length} concrete + ${surface.prefixes.length} prefixes`;

if (mode === 'write') {
  mkdirSync(dirname(targetPath), { recursive: true });
  writeFileSync(targetPath, body);
  console.log(`wrote ${targetPath} (${counts}, sha256:${digest(body)})`);
} else if (mode === 'check') {
  if (!existsSync(targetPath)) {
    console.error(`missing ${targetPath}; run pnpm contract:write`);
    process.exit(1);
  }
  const current = readFileSync(targetPath, 'utf8');
  if (current !== body) {
    console.error(`route surface drifted from v4 (${counts}); run pnpm contract:write and review the diff`);
    process.exit(1);
  }
  console.log(`route surface matches v4 (${counts}, sha256:${digest(body)})`);
} else {
  console.log(`${counts} (sha256:${digest(body)})`);
}
