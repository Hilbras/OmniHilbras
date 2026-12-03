import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

/**
 * Phase 2 surface guards.
 *
 * Each of these pins a repair whose failure mode is silent: a poll that downloads the vault still
 * looks like a poll, a `--yes` that only prints still exits 0, a missing cache still answers
 * `{cleared:true}`, and a deleted i18n provider that is still imported is a build error rather than a
 * shipping defect.
 */
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (path) => readFileSync(join(ROOT, path), 'utf8');

test('the dashboard liveness probe is the small gateway index, not the connection vault', () => {
  const probe = read('src/lib/useGatewayStatus.ts');
  assert.match(probe, /fetch\(`\$\{gatewayBase\}\/`/, 'the poll no longer targets the gateway index');
  assert.doesNotMatch(probe, /fetch\(`\$\{gatewayBase\}\/v1\/connections`/, 'the poll downloads the connection list again');
  assert.match(probe, /bridge\.gateway\.request\('\/'\)/, 'the desktop probe is not the index');

  const ipc = read('desktop/gateway-ipc.mjs');
  assert.match(ipc, /url\.pathname !== '\/'/, 'the desktop path guard does not allow the index');
});

test('setup --yes runs the fixes without a terminal, and reports what is still missing', () => {
  const setup = read('cli/commands/setup.mjs');
  const nonTty = setup.slice(setup.indexOf('if (!(process.stdin.isTTY'), setup.indexOf('// One interface for the whole session'));
  assert.match(nonTty, /if \(flags\.yes && report\.gaps\.length > 0\)/, 'the non-TTY branch never applies the gaps');
  assert.match(nonTty, /await runFix\(gap\.fix\)/, 'the non-TTY branch prints a fix instead of running it');
  assert.match(nonTty, /await inspect\(\)/, 'the exit code describes the attempt, not the remaining state');
});

test('providers does not advertise a flag it does not read', () => {
  const providers = read('cli/commands/providers.mjs');
  assert.doesNotMatch(providers, /--all/, 'the unused --all flag is still declared or documented');
  assert.doesNotMatch(read('docs/CLI.md'), /providers \[provider\] \[--all\]/);
});

test('missing measurements render as absent, not as zero', () => {
  const apiKeys = read('src/pages/ApiKeysPage.tsx');
  assert.doesNotMatch(apiKeys, /usd\.toFixed\(2\) \?\? '0\.00'/, 'a failed spend read still renders $0.00');

  const tokenSaver = read('src/pages/TokenSaverPage.tsx');
  assert.doesNotMatch(tokenSaver, /totalTokensSaved \?\? 0/, 'a missing total still renders zero tokens');
  assert.doesNotMatch(tokenSaver, /cache\?\.read \?\? 0/, 'a missing cache figure still renders zero');
  assert.match(tokenSaver, /value === undefined \? '—'/, 'the page has no absent-measurement renderer');
});

test('the i18n subsystem is gone, not merely unreferenced', () => {
  assert.equal(existsSync(join(ROOT, 'src/i18n')), false, 'the dead i18n directory still exists');
  assert.equal(existsSync(join(ROOT, 'tests/i18n.test.js')), false, 'the catalogue-only i18n test still exists');
  assert.doesNotMatch(read('src/main.tsx'), /<I18nProvider|from '\.\/i18n'/, 'the marketing entry still mounts the dead provider');
  assert.doesNotMatch(read('docs/MIGRATION-4.5.md'), /Arabic catalogues|tests\/i18n\.test\.js/, 'the docs still claim the catalogue ships');
});

test('the settings page validates its one field without bundling zod', () => {
  const settings = read('src/pages/SettingsPage.tsx');
  assert.doesNotMatch(settings, /from 'zod'/, 'zod is still imported for one port field');
  assert.match(settings, /export function validatePort\(/, 'the port rule was removed rather than replaced');
});

test('dead branches stay removed', () => {
  assert.doesNotMatch(read('Kernel/API/src/routes/media.ts'), /notImplemented/, 'the unused media stub is back');
  assert.doesNotMatch(read('src/components/DashboardShell.tsx'), /item\.pending/, 'the unreachable "Soon" branch is back');
});
