#!/usr/bin/env node
/**
 * Drives the add-account and create-key flows through the real UI, over CDP.
 *
 * The route sweep proves the pages *load*. This proves they *work*: a card's Connect opens the
 * dialog, Save writes through the gateway proxy, the account appears on the detail page, and a key
 * created from the API keys page shows its secret once. It runs against an isolated data directory.
 *
 *   node tools/dashboard/flows.mjs [--base http://127.0.0.1:20339]
 */
import { spawn } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

function argument(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? fallback : process.argv[index + 1];
}

function findChrome() {
  if (process.env.OMNIHILBRAS_CHROME) return process.env.OMNIHILBRAS_CHROME;
  const cache = join(process.env.HOME ?? '/root', '.cache/ms-playwright');
  if (existsSync(cache)) {
    for (const candidate of readdirSync(cache)
      .filter((name) => name.startsWith('chromium'))
      .sort()
      .reverse()) {
      for (const relative of [
        'chrome-headless-shell-linux64/chrome-headless-shell',
        'chrome-linux64/chrome',
        'chrome-linux/chrome',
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

class Cdp {
  #socket;
  #nextId = 1;
  #pending = new Map();
  #listeners = [];

  constructor(socket) {
    this.#socket = socket;
    socket.addEventListener('message', (event) => {
      const message = JSON.parse(event.data);
      if (message.id === undefined) {
        for (const listener of this.#listeners) listener(message);
        return;
      }
      const waiter = this.#pending.get(message.id);
      this.#pending.delete(message.id);
      if (message.error) waiter?.reject(new Error(message.error.message));
      else waiter?.resolve(message.result);
    });
  }

  onEvent(listener) {
    this.#listeners.push(listener);
  }

  send(method, params = {}, sessionId) {
    const id = this.#nextId++;
    return new Promise((resolvePromise, rejectPromise) => {
      this.#pending.set(id, { resolve: resolvePromise, reject: rejectPromise });
      this.#socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  }
}

const base = argument('base', process.env.OMNIHILBRAS_BASE ?? 'http://127.0.0.1:20339');
const chrome = findChrome();
if (!chrome) {
  console.error('No Chrome/Chromium binary found. Set OMNIHILBRAS_CHROME.');
  process.exit(1);
}

const port = 9700 + Math.floor(Math.random() * 200);
const browser = spawn(
  chrome,
  [
    `--remote-debugging-port=${port}`,
    '--headless=new',
    '--no-sandbox',
    '--disable-gpu',
    '--disable-dev-shm-usage',
    '--no-first-run',
    `--user-data-dir=${join(root, '.data', `flows-profile-${port}`)}`,
    'about:blank',
  ],
  { stdio: 'ignore' },
);

const failures = [];
function check(label, condition) {
  console.log(`${condition ? 'PASS' : 'FAIL'} ${label}`);
  if (!condition) failures.push(label);
}

try {
  let endpoint;
  for (let attempt = 0; attempt < 100 && !endpoint; attempt += 1) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/version`);
      if (response.ok) endpoint = (await response.json()).webSocketDebuggerUrl;
    } catch {
      // not listening yet
    }
    if (!endpoint) await new Promise((resolvePromise) => setTimeout(resolvePromise, 150));
  }
  if (!endpoint) throw new Error(`Chrome did not expose CDP on ${port}`);

  const socket = new WebSocket(endpoint);
  await new Promise((resolvePromise, rejectPromise) => {
    socket.addEventListener('open', () => resolvePromise(), { once: true });
    socket.addEventListener('error', () => rejectPromise(new Error('CDP socket failed')), { once: true });
  });
  const cdp = new Cdp(socket);

  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  await cdp.send('Page.enable', {}, sessionId);
  await cdp.send('Runtime.enable', {}, sessionId);
  await cdp.send('Network.enable', {}, sessionId);

  const evaluate = async (expression) => {
    const result = await cdp.send(
      'Runtime.evaluate',
      { expression, awaitPromise: true, returnByValue: true },
      sessionId,
    );
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? 'evaluate failed');
    return result.result?.value;
  };

  const goto = async (path, settle = 2200) => {
    await cdp.send('Page.navigate', { url: `${base}${path}` }, sessionId);
    await new Promise((resolvePromise) => setTimeout(resolvePromise, settle));
  };

  const waitFor = async (expression, timeout = 12000) => {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      if (await evaluate(expression)) return true;
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 200));
    }
    return false;
  };

  const httpErrors = [];
  await cdp.send('Network.enable', {}, sessionId);
  cdp.onEvent((message) => {
    if (message.method !== 'Network.responseReceived') return;
    const { response } = message.params;
    if (response.url.includes('/v1/') && response.status >= 400) {
      httpErrors.push(`${response.status} ${new URL(response.url).pathname}`);
    }
  });

  // 1. Add an account for a no-key provider through the card's Connect button.
  await goto('/dashboard/providers');
  // The catalogue renders group by group, so the local group (and Ollama) appears after the first
  // paint. Wait for the card instead of assuming it is already in the DOM.
  const cardReady = await waitFor(`Boolean(document.querySelector('a[aria-label="Open Ollama provider"]'))`, 15000);
  check('Ollama card is rendered', cardReady);
  await evaluate(`
    (() => {
      const link = document.querySelector('a[aria-label="Open Ollama provider"]');
      const card = link.closest('article');
      const button = [...card.querySelectorAll('button')].find((node) => node.textContent.trim() === 'Connect');
      if (!button) throw new Error('Connect button not found on the Ollama card');
      button.click();
      return true;
    })()
  `);
  const dialogOpen = await waitFor(`Boolean(document.querySelector('#add-provider-title'))`);
  check('Connect opens the add-account dialog', dialogOpen);

  await evaluate(`
    (() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      const type = (input, value) => {
        setter.call(input, value);
        input.dispatchEvent(new Event('input', { bubbles: true }));
      };
      type(document.querySelector('#connection-name'), 'Smoke account');
      // Ollama shows an endpoint field; the form will not save without one.
      const endpoint = [...document.querySelectorAll('input')].find((input) =>
        input.placeholder === 'http://localhost:8000/v1',
      );
      if (endpoint && !endpoint.value) type(endpoint, 'http://127.0.0.1:11434/v1');
      return true;
    })()
  `);
  await evaluate(`
    (() => {
      const save = [...document.querySelectorAll('button')].find((node) => node.textContent.trim() === 'Save');
      if (save.disabled) return 'disabled';
      save.click();
      return 'clicked';
    })()
  `);
  const dialogClosed = await waitFor(`!document.querySelector('#add-provider-title')`, 15000);
  check('Save closes the dialog (account written through the proxy)', dialogClosed);

  const accountError = await evaluate(`
    (() => {
      const text = document.body.innerText;
      const match = text.match(/Origin is not allowlisted|The request could not/);
      return match ? match[0] : '';
    })()
  `);
  check(`no permission error after save${accountError ? ` (${accountError})` : ''}`, accountError === '');

  await goto('/dashboard/providers/ollama');
  // The detail page fetches connections after mount; wait for the row rather than reading the first frame.
  const accountListed = await waitFor(`document.body.innerText.includes('Smoke account')`, 15000);
  check('saved account is listed on the provider detail page', accountListed);

  // 2. Create a key and see its secret once.
  await goto('/dashboard/keys');
  await evaluate(`
    (() => {
      const button = [...document.querySelectorAll('button')].find((node) => node.textContent.trim() === 'Create key');
      button.click();
      return true;
    })()
  `);
  const keyDialog = await waitFor(`Boolean(document.querySelector('#api-key-name'))`);
  check('Create key opens its dialog', keyDialog);
  await evaluate(`
    (() => {
      const input = document.querySelector('#api-key-name');
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(input, 'Smoke key');
      input.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()
  `);
  await evaluate(`
    (() => {
      const create = [...document.querySelectorAll('button')].find((node) => node.textContent.trim() === 'Create');
      create.click();
      return true;
    })()
  `);
  const secretShown = await waitFor(`document.body.innerText.includes('oh_')`, 12000);
  check('created key returns its secret once', secretShown);
  const keyNamed = await waitFor(`document.body.innerText.includes('Smoke key')`, 12000);
  check('created key is named in the table', keyNamed);

  check('no /v1 response was refused', httpErrors.length === 0);

  socket.close();
} finally {
  browser.kill('SIGKILL');
}

if (failures.length > 0) {
  console.log(`\n${failures.length} check(s) failed`);
  process.exitCode = 1;
} else {
  console.log('\nAll flow checks passed');
}
