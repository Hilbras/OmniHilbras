import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

/**
 * Every durable store reads with a byte cap.
 *
 * A state document's `read()` defaults to no limit. Ten stores used that default — audit, MITM,
 * provider nodes, jobs, proxy pools, virtual models, skills, tunnels, workspaces and request details —
 * so a corrupted or hostile multi-gigabyte file was copied into memory before JSON.parse refused it.
 * The cap belongs at the call site because only the store knows a plausible size.
 */
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CORE = join(ROOT, 'Kernel', 'API', 'src', 'core');

test('no core store reads a state document without a byte bound', () => {
  const offenders = [];
  for (const file of readdirSync(CORE).filter((name) => name.endsWith('.ts'))) {
    const source = readFileSync(join(CORE, file), 'utf8');
    // A state document is always named `…document`; a stream reader's `read()` takes no bytes and is
    // a different interface, so the pattern is narrowed to the former rather than every `.read()`.
    if (/document\.read\(\)/i.test(source)) offenders.push(file);
  }
  assert.deepEqual(offenders, [], `store reads with no byte cap: ${offenders.join(', ')}`);
});

test('the settings file is size-checked before it is read', () => {
  const source = readFileSync(join(CORE, 'settings.ts'), 'utf8');
  assert.match(source, /statSync\(path\)\.size > 1024 \* 1024/, 'the boot-time settings read has no size check');
});
