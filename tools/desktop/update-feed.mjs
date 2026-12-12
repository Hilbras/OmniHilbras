#!/usr/bin/env node
/**
 * Serve one packaged release as an electron-updater generic feed.
 *
 * The packaged app reads `latest*.yml` (or a channel file) from this directory and downloads the
 * artifact it names. GitHub Releases has the same layout, so a check that works here exercises the
 * same provider code path without publishing anything.
 *
 * Usage:
 *   node tools/desktop/update-feed.mjs apps/desktop/release --port 20338
 *
 * The server is loopback-only by default. It serves regular files, supports HEAD and a single byte
 * range, and refuses any path that resolves outside the release directory.
 */
import { createReadStream, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, resolve, sep } from 'node:path';

function argument(name, fallback) {
  const index = process.argv.indexOf(name);
  return index === -1 ? fallback : process.argv[index + 1];
}

const root = resolve(process.argv[2] ?? 'apps/desktop/release');
const port = Number(argument('--port', '20338'));
const host = argument('--host', '127.0.0.1');
const quiet = process.argv.includes('--quiet');

if (!Number.isInteger(port) || port < 1 || port > 65535) {
  console.error('--port must be an integer between 1 and 65535');
  process.exit(2);
}
try {
  if (!statSync(root).isDirectory()) throw new Error('not a directory');
} catch (error) {
  console.error(`Update feed directory is not readable: ${root} (${error.message})`);
  process.exit(2);
}

const TYPES = {
  '.yml': 'text/yaml; charset=utf-8',
  '.yaml': 'text/yaml; charset=utf-8',
  '.json': 'application/json',
  '.appimage': 'application/octet-stream',
  '.deb': 'application/vnd.debian.binary-package',
  '.dmg': 'application/x-apple-diskimage',
  '.zip': 'application/zip',
  '.exe': 'application/vnd.microsoft.portable-executable',
};

function fileFor(urlPath) {
  let pathname;
  try {
    pathname = decodeURIComponent(urlPath.split('?')[0]);
  } catch {
    return undefined;
  }
  if (pathname === '/' || pathname.endsWith('/')) return undefined;
  const target = resolve(root, `.${pathname}`);
  if (target !== root && !target.startsWith(root + sep)) return undefined;
  try {
    const stat = statSync(target);
    return stat.isFile() ? { path: target, size: stat.size } : undefined;
  } catch {
    return undefined;
  }
}

const server = createServer((request, response) => {
  const started = Date.now();
  const finish = (status, note = '') => {
    if (!quiet) {
      console.log(`${request.method} ${request.url} ${status}${note ? ` ${note}` : ''} ${Date.now() - started}ms`);
    }
  };

  if (request.method !== 'GET' && request.method !== 'HEAD') {
    response.writeHead(405, { allow: 'GET, HEAD', 'content-type': 'text/plain' });
    response.end('method not allowed');
    finish(405);
    return;
  }

  const file = fileFor(request.url ?? '/');
  if (!file) {
    response.writeHead(404, { 'content-type': 'text/plain' });
    response.end('not found');
    finish(404);
    return;
  }

  const type = TYPES[extname(file.path).toLowerCase()] ?? 'application/octet-stream';
  const headers = {
    'content-type': type,
    'content-length': String(file.size),
    'accept-ranges': 'bytes',
    'cache-control': 'no-store',
  };

  const range = /^bytes=(\d+)-(\d*)$/.exec(request.headers.range ?? '');
  if (range) {
    const start = Number(range[1]);
    const end = range[2] ? Math.min(Number(range[2]), file.size - 1) : file.size - 1;
    if (!Number.isInteger(start) || start > end || start >= file.size) {
      response.writeHead(416, { 'content-range': `bytes */${file.size}` });
      response.end();
      finish(416);
      return;
    }
    response.writeHead(206, {
      ...headers,
      'content-length': String(end - start + 1),
      'content-range': `bytes ${start}-${end}/${file.size}`,
    });
    if (request.method === 'HEAD') {
      response.end();
      finish(206, `bytes ${start}-${end}`);
      return;
    }
    createReadStream(file.path, { start, end }).pipe(response);
    finish(206, `bytes ${start}-${end}`);
    return;
  }

  response.writeHead(200, headers);
  if (request.method === 'HEAD') {
    response.end();
    finish(200);
    return;
  }
  createReadStream(file.path).pipe(response);
  finish(200, `${file.size} bytes`);
});

server.listen(port, host, () => {
  console.log(`Update feed  http://${host}:${port}`);
  console.log(`Serving      ${root}`);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    server.close(() => process.exit(0));
  });
}
