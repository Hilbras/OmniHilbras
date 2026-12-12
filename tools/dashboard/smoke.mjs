#!/usr/bin/env node
/**
 * A headless sweep of the dashboard over CDP, with no browser automation dependency.
 *
 * It launches the installed Chrome/Chromium headless shell, opens every route, and fails on any
 * page exception, console error, or `/v1` response at 400 or above. That is the check a source port
 * needs: the pages are v4's, so the thing worth proving is that every one of them runs against the
 * v5 gateway without an error.
 *
 *   node tools/dashboard/smoke.mjs [--base http://127.0.0.1:20337] [--screenshot dir]
 *
 * Environment:
 *   OMNIHILBRAS_CHROME   path to a Chrome/Chromium binary (default: the newest Playwright cache)
 *   OMNIHILBRAS_BASE     base URL (default http://127.0.0.1:20337)
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

const ROUTES = [
  '/dashboard',
  '/dashboard/providers',
  '/dashboard/providers/openai',
  '/dashboard/models',
  '/dashboard/routing',
  '/dashboard/keys',
  '/dashboard/usage',
  '/dashboard/logs',
  '/dashboard/settings',
  '/dashboard/backup',
  '/dashboard/about',
  '/dashboard/token-saver',
  '/dashboard/prompts',
  '/dashboard/mitm',
  '/dashboard/proxy-pools',
  '/dashboard/tunnels',
  '/dashboard/skills',
  '/dashboard/mcp',
  '/dashboard/translators',
  '/dashboard/cli-tools',
];

function argument(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? fallback : process.argv[index + 1];
}

function findChrome() {
  if (process.env.OMNIHILBRAS_CHROME) return process.env.OMNIHILBRAS_CHROME;
  const cache = join(process.env.HOME ?? '/root', '.cache/ms-playwright');
  if (existsSync(cache)) {
    const candidates = readdirSync(cache)
      .filter((name) => name.startsWith('chromium_headless_shell-') || name.startsWith('chromium-'))
      .sort()
      .reverse();
    for (const candidate of candidates) {
      for (const relative of [
        'chrome-headless-shell-linux64/chrome-headless-shell',
        'chrome-linux/chrome',
        'chrome-linux64/chrome',
      ]) {
        const path = join(cache, candidate, relative);
        if (existsSync(path)) return path;
      }
    }
  }
  for (const path of ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser']) {
    if (existsSync(path)) return path;
  }
  return undefined;
}

/** One CDP connection: send(method, params, sessionId) resolves the reply; events go to listeners. */
class Cdp {
  #socket;
  #nextId = 1;
  #pending = new Map();
  #listeners;

  constructor(socket, listeners) {
    this.#socket = socket;
    this.#listeners = listeners;
    socket.addEventListener('message', (event) => {
      const message = JSON.parse(event.data);
      if (message.id !== undefined) {
        const waiter = this.#pending.get(message.id);
        this.#pending.delete(message.id);
        if (message.error) waiter?.reject(new Error(`${message.error.message} (${message.error.code})`));
        else waiter?.resolve(message.result);
        return;
      }
      for (const listener of this.#listeners) listener(message);
    });
  }

  send(method, params = {}, sessionId) {
    const id = this.#nextId++;
    return new Promise((resolvePromise, rejectPromise) => {
      this.#pending.set(id, { resolve: resolvePromise, reject: rejectPromise });
      this.#socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  }

  close() {
    this.#socket.close();
  }
}

async function connect(url) {
  const socket = new WebSocket(url);
  await new Promise((resolvePromise, rejectPromise) => {
    socket.addEventListener('open', () => resolvePromise(), { once: true });
    socket.addEventListener('error', () => rejectPromise(new Error(`CDP socket failed: ${url}`)), { once: true });
  });
  return socket;
}

const base = argument('base', process.env.OMNIHILBRAS_BASE ?? 'http://127.0.0.1:20337');
const screenshotDir = argument('screenshot');
const chrome = findChrome();
if (!chrome) {
  console.error('No Chrome/Chromium binary found. Set OMNIHILBRAS_CHROME.');
  process.exit(1);
}

const port = 9300 + Math.floor(Math.random() * 400);
const profile = join(root, '.data', `smoke-profile-${port}`);
const browser = spawn(
  chrome,
  [
    `--remote-debugging-port=${port}`,
    '--headless=new',
    '--no-sandbox',
    '--disable-gpu',
    '--disable-dev-shm-usage',
    '--no-first-run',
    '--no-default-browser-check',
    `--user-data-dir=${profile}`,
    'about:blank',
  ],
  { stdio: 'ignore' },
);

async function devtools() {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/version`);
      if (response.ok) return (await response.json()).webSocketDebuggerUrl;
    } catch {
      // not listening yet
    }
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 150));
  }
  throw new Error(`Chrome did not expose CDP on ${port}`);
}

const failures = [];
let completed = 0;

try {
  const endpoint = await devtools();
  const socket = await connect(endpoint);
  const listeners = [];
  const cdp = new Cdp(socket, listeners);

  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });

  await cdp.send('Page.enable', {}, sessionId);
  await cdp.send('Runtime.enable', {}, sessionId);
  await cdp.send('Log.enable', {}, sessionId);
  await cdp.send('Network.enable', {}, sessionId);
  await cdp.send(
    'Emulation.setDeviceMetricsOverride',
    {
      width: 1440,
      height: 1000,
      deviceScaleFactor: 1,
      mobile: false,
    },
    sessionId,
  );

  let collecting = false;
  const problems = [];
  listeners.push((message) => {
    if (!collecting) return;
    if (message.method === 'Runtime.exceptionThrown') {
      const detail = message.params.exceptionDetails;
      problems.push(`exception: ${detail.exception?.description ?? detail.text}`);
    }
    if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') {
      const text = message.params.args
        .map((arg) => arg.value ?? arg.description ?? '')
        .join(' ')
        .slice(0, 300);
      problems.push(`console: ${text}`);
    }
    if (message.method === 'Log.entryAdded' && message.params.entry.level === 'error') {
      problems.push(`log: ${message.params.entry.text.slice(0, 300)}`);
    }
    if (message.method === 'Network.responseReceived') {
      const { response } = message.params;
      if (response.url.includes('/v1/') && response.status >= 400) {
        problems.push(`http ${response.status} ${new URL(response.url).pathname}`);
      }
    }
  });

  if (screenshotDir) mkdirSync(screenshotDir, { recursive: true });

  for (const route of ROUTES) {
    collecting = true;
    const navigation = await cdp.send('Page.navigate', { url: `${base}${route}` }, sessionId);
    if (navigation.errorText) problems.push(`navigate: ${navigation.errorText}`);
    // Wait for the document plus one settle window; the SPA fetches its data after mount.
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 2200));
    collecting = false;

    const text = await cdp
      .send('Runtime.evaluate', { expression: 'document.body.innerText.length', returnByValue: true }, sessionId)
      .catch(() => ({ result: { value: 0 } }));

    if (screenshotDir) {
      const shot = await cdp.send('Page.captureScreenshot', { format: 'png' }, sessionId);
      writeFileSync(join(screenshotDir, `${route.replaceAll('/', '_')}.png`), Buffer.from(shot.data, 'base64'));
    }

    const unique = [...new Set(problems)];
    problems.length = 0;
    completed += 1;
    if (unique.length > 0) {
      failures.push({ route, problems: unique });
      console.log(`FAIL ${route}  chars=${text.result?.value ?? 0}`);
      for (const problem of unique) console.log(`     ${problem}`);
    } else {
      console.log(`PASS ${route}  chars=${text.result?.value ?? 0}`);
    }
  }

  cdp.close();
} finally {
  browser.kill('SIGKILL');
}

console.log(`\n${completed - failures.length}/${completed} routes clean`);
if (failures.length > 0) process.exitCode = 1;
