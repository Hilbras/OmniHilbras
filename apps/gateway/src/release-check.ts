/**
 * The latest published version a browser dashboard can offer.
 *
 * A browser cannot replace itself, so the web notice answers a different question from the desktop
 * updater: "what does npm publish, and what command installs it?" npm is the source because the
 * command shown beside the notice is `npm i -g @hilbras/omnihilbras@latest` — reading GitHub here
 * could report a release that npm had not published yet.
 *
 * The request is fixed (no caller-supplied URL), cached, and time-bounded so a registry outage
 * cannot slow every dashboard load.
 */

const NPM_LATEST = 'https://registry.npmjs.org/@hilbras/omnihilbras/latest';
const SUCCESS_TTL_MS = 6 * 60 * 60_000;
const FAILURE_TTL_MS = 5 * 60_000;

export interface LatestRelease {
  version?: string;
  unavailable?: boolean;
  reason?: string;
}

let cached: { at: number; result: LatestRelease } | undefined;

/** Exported for tests only; production keeps the cache for the process lifetime. */
export function resetReleaseCheck(): void {
  cached = undefined;
}

export async function latestPublishedRelease(
  options: { fetchImpl?: typeof fetch; now?: () => number } = {},
): Promise<LatestRelease> {
  const now = options.now ?? Date.now;
  const at = now();
  if (cached && at - cached.at < (cached.result.unavailable ? FAILURE_TTL_MS : SUCCESS_TTL_MS)) {
    return cached.result;
  }

  const doFetch = options.fetchImpl ?? fetch;
  let result: LatestRelease;
  try {
    const response = await doFetch(NPM_LATEST, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(4000),
    });
    if (!response.ok) throw new Error(`npm registry answered HTTP ${response.status}.`);
    const body = (await response.json()) as { version?: unknown };
    const version = typeof body.version === 'string' ? body.version.trim() : '';
    if (!/^\d/.test(version)) throw new Error('npm registry returned no version.');
    result = { version };
  } catch (error) {
    result = {
      unavailable: true,
      reason: error instanceof Error ? error.message : 'the npm registry could not be reached',
    };
  }
  cached = { at, result };
  return result;
}
