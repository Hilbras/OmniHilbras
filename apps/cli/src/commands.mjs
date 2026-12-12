import { spawn } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dataDir, logFile, pidFile, readPid, resolveGatewayEntry, tokenFile } from './paths.mjs';
import { isAlive, tailFile, waitForHealth } from './process.mjs';

export function parseArgs(argv) {
  const output = { _: [] };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg.startsWith('--')) {
      const key = arg.slice(2);
      const next = argv[index + 1];
      if (next && !next.startsWith('--')) {
        output[key] = next;
        index += 1;
      } else {
        output[key] = true;
      }
    } else {
      output._.push(arg);
    }
  }
  return output;
}

export function portOf(args) {
  return Number(args.port ?? process.env.OMNIHILBRAS_PORT ?? 20138);
}

export async function start(args) {
  const dir = dataDir();
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const record = readPid(dir);
  if (record && isAlive(record.pid)) {
    console.log(`Gateway already running (pid ${record.pid}, port ${record.port}).`);
    return 0;
  }

  const port = portOf(args);
  const entry = resolveGatewayEntry();
  if (!existsSync(entry)) throw new Error(`gateway entry not found: ${entry}`);

  const fd = openSync(logFile(dir), 'a', 0o600);
  const child = spawn(process.execPath, [entry], {
    detached: true,
    stdio: ['ignore', fd, fd],
    env: { ...process.env, OMNIHILBRAS_DATA_DIR: dir, OMNIHILBRAS_PORT: String(port) },
  });
  child.unref();
  closeSync(fd);
  if (!child.pid) throw new Error('failed to spawn the gateway');

  writeFileSync(pidFile(dir), `${JSON.stringify({ pid: child.pid, port, startedAt: new Date().toISOString() })}\n`, {
    mode: 0o600,
  });

  try {
    const health = await waitForHealth(port);
    console.log(`Gateway running (pid ${child.pid}) at http://127.0.0.1:${port}`);
    console.log(`Build ${health.build?.version ?? 'unknown'} · data ${dir}`);
    console.log(`Token ${tokenFile(dir)}`);
    return 0;
  } catch (error) {
    const tail = tailFile(logFile(dir), 20);
    if (tail) console.error(tail);
    throw error;
  }
}

export async function stop() {
  const dir = dataDir();
  const record = readPid(dir);
  if (!record || !isAlive(record.pid)) {
    rmSync(pidFile(dir), { force: true });
    console.log('Gateway is not running.');
    return 0;
  }

  process.kill(record.pid, 'SIGTERM');
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline && isAlive(record.pid)) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  if (isAlive(record.pid)) process.kill(record.pid, 'SIGKILL');
  rmSync(pidFile(dir), { force: true });
  console.log(`Stopped gateway (pid ${record.pid}).`);
  return 0;
}

export async function status(args) {
  const dir = dataDir();
  const record = readPid(dir);
  const alive = record ? isAlive(record.pid) : false;
  let health = null;
  if (alive) {
    try {
      health = await waitForHealth(record.port, 1500);
    } catch {
      health = null;
    }
  }
  const snapshot = {
    running: alive,
    pid: record?.pid ?? null,
    port: record?.port ?? null,
    healthy: health !== null,
    build: health?.build?.version ?? null,
    dataDir: dir,
    tokenPath: tokenFile(dir),
  };
  if (args.json) {
    console.log(JSON.stringify(snapshot, null, 2));
  } else if (alive) {
    console.log(`Gateway running (pid ${record.pid}, port ${record.port})`);
    console.log(`Health  ${health ? `ok · build ${health.build?.version ?? 'unknown'}` : 'not answering'}`);
    console.log(`Data    ${dir}`);
    console.log(`Token   ${tokenFile(dir)}`);
  } else {
    console.log('Gateway is not running.');
  }
  return alive ? 0 : 1;
}

export function logs(args) {
  const dir = dataDir();
  const text = tailFile(logFile(dir), Number(args.lines ?? 40));
  if (!text) {
    console.log('No gateway log yet.');
    return 1;
  }
  console.log(text);
  return 0;
}

export function token() {
  const path = tokenFile();
  if (!existsSync(path)) {
    console.error(`No dashboard token at ${path}; start the gateway first.`);
    return 1;
  }
  console.log(readFileSync(path, 'utf8').trim());
  return 0;
}

export async function restart(args) {
  await stop();
  return start(args);
}

export function version() {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  console.log(pkg.version);
  return 0;
}

export function help() {
  console.log(`OmniHilbras 5 — local AI gateway

Usage:
  omnihilbras <command> [options]

Commands:
  start [--port N]    Start the gateway in the background
  stop                Stop the running gateway
  restart [--port N]  Stop, then start
  status [--json]     Show process and health
  logs [--lines N]    Print the gateway log tail (default 40)
  token               Print the dashboard token
  version             Print the CLI version
  help                Show this help

Environment:
  OMNIHILBRAS_DATA_DIR        State directory (default ~/.config/omnihilbras)
  OMNIHILBRAS_PORT            Gateway port (default 20138)
  OMNIHILBRAS_GATEWAY_ENTRY   Override the gateway entry file
  OMNIHILBRAS_PROVIDER_URL    Upstream OpenAI-compatible base URL
  OMNIHILBRAS_MODEL           Public model id routed upstream`);
  return 0;
}
