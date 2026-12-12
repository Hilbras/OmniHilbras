/**
 * Kiro's client-version gate.
 *
 * Kiro reads the product token in the User-Agent (`KiroIDE-<version>`) and rejects an outdated one
 * with "This version of Kiro is no longer supported." The version is read from the same update feed
 * the IDE polls, cached, with an operator override and a pin only for an offline machine. A hardcoded
 * version ages out silently; this does not.
 */
const VERSION_FEED = 'https://prod.download.desktop.kiro.dev/stable/metadata-linux-x64-stable.json';
const CACHE_TTL_MS = 6 * 60 * 60 * 1000;
/** Used only when the feed cannot be reached. Current as of 2026-12-10. */
const PINNED_VERSION = '1.7.2';

let cached: { version: string; at: number } | undefined;

export async function kiroClientVersion(
  options: { fetchImpl?: typeof fetch; now?: () => number; env?: Readonly<Record<string, string | undefined>> } = {},
): Promise<string> {
  const env = options.env ?? process.env;
  const override = env.OMNIHILBRAS_KIRO_IDE_VERSION?.trim();
  if (override) return override.replace(/^KiroIDE-/i, '');

  const now = options.now?.() ?? Date.now();
  if (cached && now - cached.at < CACHE_TTL_MS) return cached.version;

  try {
    const response = await (options.fetchImpl ?? fetch)(VERSION_FEED, {
      signal: AbortSignal.timeout(4_000),
    });
    const body = (await response.json()) as { currentRelease?: unknown };
    const version = typeof body.currentRelease === 'string' ? body.currentRelease.trim() : '';
    if (/^\d+\.\d+\.\d+/.test(version)) {
      cached = { version, at: now };
      return version;
    }
  } catch {
    // Offline or the feed moved; the pin is a version the gate has accepted.
  }
  return PINNED_VERSION;
}

/** Both headers Kiro reads, carrying the version token. */
export function kiroIdentity(version: string, machineId?: string): { userAgent: string; amzUserAgent: string } {
  const token = machineId ? `KiroIDE-${version}-${machineId}` : `KiroIDE-${version}`;
  return { userAgent: `aws-sdk-js/3.0.0 ${token}`, amzUserAgent: `aws-sdk-js/3.0.0 ${token}` };
}

export function clearKiroVersionCache(): void {
  cached = undefined;
}
