#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Generate a CycloneDX 1.5 SBOM from the installed workspace tree.
 *
 * The source of truth is `pnpm list -r --depth Infinity --json`: it is the actual resolved tree,
 * including transitive dependencies, overrides and workspace links. Each unique `name@version`
 * becomes one component; a package that appears in several projects is listed once.
 *
 * Usage: node tools/release/sbom.mjs [--out artifacts/sbom.cdx.json]
 */

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, '../..');

const args = process.argv.slice(2);
const outIndex = args.indexOf('--out');
const out = outIndex >= 0 && args[outIndex + 1] ? resolve(repo, args[outIndex + 1]) : join(repo, 'artifacts/sbom.cdx.json');

const projects = JSON.parse(
  execFileSync('pnpm', ['list', '-r', '--depth', 'Infinity', '--json'], {
    cwd: repo,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'ignore'],
  }),
);

const rootPackage = JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8'));

function isWorkspaceProject(name) {
  return Array.isArray(projects) && projects.some((project) => project.name === name);
}

function purl(name, version) {
  const slash = name.indexOf('/');
  if (name.startsWith('@') && slash > 0) {
    return `pkg:npm/${encodeURIComponent(name.slice(0, slash))}/${encodeURIComponent(name.slice(slash + 1))}@${encodeURIComponent(version)}`;
  }
  return `pkg:npm/${encodeURIComponent(name)}@${encodeURIComponent(version)}`;
}

/** name@version → component. The first occurrence wins; `resolved` and scope are merged in. */
const components = new Map();

function add(name, info) {
  if (typeof name !== 'string' || !info || typeof info !== 'object') return;
  const version = typeof info.version === 'string' ? info.version : '';
  // Workspace links and git/file specs are not registry artifacts.
  if (!version || version.startsWith('link:') || version.startsWith('file:')) return;
  const key = `${name}@${version}`;
  if (components.has(key)) return;
  const resolved = typeof info.resolved === 'string' && /^https?:/.test(info.resolved) ? info.resolved : undefined;
  components.set(key, {
    'bom-ref': key,
    type: isWorkspaceProject(name) ? 'application' : 'library',
    name,
    version,
    purl: purl(name, version),
    ...(resolved ? { externalReferences: [{ type: 'distribution', url: resolved }] } : {}),
  });
}

function walk(tree) {
  if (!tree || typeof tree !== 'object') return;
  for (const [name, info] of Object.entries(tree)) {
    add(name, info);
    if (info && typeof info === 'object') {
      walk(info.dependencies);
      walk(info.devDependencies);
      walk(info.optionalDependencies);
      walk(info.peerDependencies);
    }
  }
}

for (const project of Array.isArray(projects) ? projects : []) {
  // Workspace packages are linked, so their own versions never appear in a dependency map. Record
  // them from the project listing; the root package is the SBOM's metadata component instead.
  if (project.path !== repo && typeof project.name === 'string' && typeof project.version === 'string') {
    add(project.name, { version: project.version });
  }
  walk(project.dependencies);
  walk(project.devDependencies);
}

const sorted = [...components.values()].sort((a, b) => a['bom-ref'].localeCompare(b['bom-ref']));

const bom = {
  bomFormat: 'CycloneDX',
  specVersion: '1.5',
  version: 1,
  metadata: {
    timestamp: new Date().toISOString(),
    tools: [{ vendor: 'OmniHilbras', name: 'sbom', version: '1' }],
    component: {
      type: 'application',
      name: rootPackage.name ?? 'omnihilbras',
      version: rootPackage.version ?? '0.0.0',
      purl: purl(rootPackage.name ?? 'omnihilbras', rootPackage.version ?? '0.0.0'),
    },
  },
  components: sorted,
};

mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, `${JSON.stringify(bom, null, 2)}\n`);
console.log(`wrote ${out} (${sorted.length} components)`);
