/**
 * Taking back the desktop gateway port from a previous OmniHilbras run.
 *
 * The desktop app owns one fixed gateway port. A crash, a force-quit or an install that replaced the
 * app can leave the previous gateway listening there. Starting a second one then fails with
 * EADDRINUSE and the window opens into a dead state.
 *
 * The reclaim is deliberately narrow: it only kills a listener that answers `/health` as
 * `omnihilbras-gateway`. A foreign service on that port is reported and left alone — killing an
 * arbitrary process because it happens to hold a port is not a recovery, it is data loss.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname } from 'node:path';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function readPidFile(file) {
  try {
    const pid = Number(readFileSync(file, 'utf8').trim());
    return Number.isInteger(pid) && pid > 0 ? pid : undefined;
  } catch {
    return undefined;
  }
}

export function writePidFile(file, pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    // The gateway may not have created the shared data directory yet when the child spawns; the pid
    // file is recovery information, never a reason to abort startup.
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    writeFileSync(file, `${pid}\n`, { mode: 0o600 });
    return true;
  } catch {
    return false;
  }
}

export function removePidFile(file) {
  try {
    rmSync(file, { force: true });
  } catch {
    // A read-only home still lets the app run; a stale pid file only costs one failed reclaim.
  }
}

export function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export function portAvailable(port, host = '127.0.0.1') {
  return new Promise((resolve) => {
    const server = createServer();
    const finish = (available) => server.close(() => resolve(available));
    server.once('error', () => resolve(false));
    server.once('listening', () => finish(true));
    server.listen(port, host);
  });
}

/** The PID actually listening on the port, when the platform can say. */
export function listenerPid(port) {
  try {
    if (process.platform === 'win32') {
      const output = execFileSync('netstat', ['-ano', '-p', 'tcp'], { encoding: 'utf8', timeout: 2_000 });
      const line = output.split(/\r?\n/).find((entry) => entry.includes(`:${port}`) && /LISTENING/i.test(entry));
      const pid = Number(line?.trim().split(/\s+/).at(-1));
      return Number.isInteger(pid) && pid > 0 ? pid : undefined;
    }
    const output = execFileSync('lsof', ['-ti', `tcp:${port}`, '-sTCP:LISTEN'], {
      encoding: 'utf8',
      timeout: 2_000,
    });
    const pid = Number(output.trim().split(/\s+/)[0]);
    return Number.isInteger(pid) && pid > 0 ? pid : undefined;
  } catch {
    return undefined;
  }
}

export async function gatewayAnswers(port, timeoutMs = 1_500) {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/health?light=1`, {
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) return false;
    const body = await response.json();
    return body?.service === 'omnihilbras-gateway';
  } catch {
    return false;
  }
}

/**
 * Free the fixed desktop port from a previous OmniHilbras gateway.
 *
 * Returns:
 * - `{status:'free'}` — nothing was listening (a stale pid file is removed);
 * - `{status:'reclaimed', pid}` — an OmniHilbras gateway was stopped;
 * - `{status:'foreign'}` — another service holds it; nothing was touched;
 * - `{status:'unknown-owner'}` — it answers as OmniHilbras but no PID could be determined.
 */
export async function reclaimDesktopPort({ port, pidFile, log = () => {} }) {
  if (await portAvailable(port)) {
    if (existsSync(pidFile)) removePidFile(pidFile);
    return { status: 'free' };
  }
  if (!(await gatewayAnswers(port))) return { status: 'foreign' };

  let pid = listenerPid(port);
  if (!pid) {
    const recorded = readPidFile(pidFile);
    if (pidAlive(recorded)) pid = recorded;
  }
  if (!pid) return { status: 'unknown-owner' };

  log(`Port ${port} is held by an OmniHilbras gateway (pid ${pid}); stopping it.`);
  try {
    process.kill(pid, 'SIGTERM');
  } catch {
    // It exited between the probe and the signal.
  }
  // The port is the resource we need. A process can be alive as a zombie while its socket is already
  // closed; waiting for the zombie would burn the whole timeout for nothing.
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline && !(await portAvailable(port))) {
    await sleep(150);
  }
  if (!(await portAvailable(port)) && pidAlive(pid)) {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // Already gone.
    }
  }
  const finalDeadline = Date.now() + 3_000;
  while (Date.now() < finalDeadline && !(await portAvailable(port))) await sleep(150);
  removePidFile(pidFile);
  return { status: 'reclaimed', pid };
}
