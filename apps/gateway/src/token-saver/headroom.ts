import type { TokenSaverConfig } from './config.ts';

/** Headroom URL policy (loopback unless the owner enabled remote, metadata hosts always refused). */
/** Hosts that are never a compression service: cloud metadata endpoints. */
export const HEADROOM_METADATA_HOSTS = new Set([
  '169.254.169.254',
  '100.100.100.200',
  'metadata.google.internal',
  'metadata',
  'fd00:ec2::254',
  '[fd00:ec2::254]',
  '::ffff:169.254.169.254',
  '[::ffff:169.254.169.254]',
]);

export function isLoopbackHostname(host: string): boolean {
  return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
}

/**
 * The Headroom URL must be loopback unless an owner explicitly enabled `allowRemote`. Remote URLs
 * must use https, and cloud metadata hosts are refused even with `allowRemote`.
 */
export function headroomUrlAllowed(value: string, allowRemote: boolean): boolean {
  try {
    const url = new URL(value);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
    const host = url.hostname.toLowerCase();
    if (HEADROOM_METADATA_HOSTS.has(host)) return false;
    if (isLoopbackHostname(host)) return true;
    return allowRemote && url.protocol === 'https:';
  } catch {
    return false;
  }
}

export async function headroomHealth(
  config: TokenSaverConfig,
): Promise<{ ok: boolean; url?: string; status?: number; reason?: string }> {
  const headroom = config.headroom;
  if (!headroom?.enabled) return { ok: false, reason: 'disabled' };
  if (!headroomUrlAllowed(headroom.url, headroom.allowRemote)) {
    return { ok: false, reason: 'The headroom URL is not loopback.' };
  }
  try {
    const response = await fetch(new URL('/health', headroom.url), { signal: AbortSignal.timeout(1_500) });
    await response.body?.cancel().catch(() => undefined);
    return { ok: response.ok, url: headroom.url, status: response.status };
  } catch (error) {
    return {
      ok: false,
      url: headroom.url,
      reason: error instanceof Error ? error.message : 'Headroom did not answer.',
    };
  }
}
