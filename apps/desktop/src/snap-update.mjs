/**
 * Snap Store update facts.
 *
 * A snap cannot replace itself: snapd does, and App Center is the surface a person sees. The app can
 * still tell whether a newer stable revision exists, and hand the click to App Center.
 */

const ARCH = { x64: 'amd64', ia32: 'i386', arm64: 'arm64', arm: 'armhf' };

/** The stable revision for this machine's architecture, or undefined when the Store lists none. */
export function snapStableVersion(payload, arch = process.arch) {
  const rows = Array.isArray(payload?.['channel-map']) ? payload['channel-map'] : [];
  const wanted = ARCH[arch] ?? arch;
  for (const row of rows) {
    const channel = row?.channel;
    if (!channel || channel.name !== 'stable') continue;
    if (channel.track && channel.track !== 'latest') continue;
    if (channel.architecture && channel.architecture !== wanted) continue;
    if (typeof row.version === 'string' && row.version.trim()) return row.version.trim();
  }
  return undefined;
}

/**
 * Semver order for the versions the project publishes (`5.1.0`, optionally with a `-rc.1` suffix).
 * Pulled to the main process because the dashboard's copy is not packaged into the Electron main.
 */
export function compareVersions(left, right) {
  const parse = (value) => {
    const clean = String(value ?? '')
      .trim()
      .replace(/^v/i, '');
    const [core, pre = ''] = clean.split('-', 2);
    return {
      parts: core.split('.').map((part) => {
        const parsed = Number.parseInt(part, 10);
        return Number.isFinite(parsed) ? parsed : 0;
      }),
      pre: pre ? pre.split('.') : [],
    };
  };
  const a = parse(left);
  const b = parse(right);
  const length = Math.max(a.parts.length, b.parts.length);
  for (let index = 0; index < length; index += 1) {
    const difference = (a.parts[index] ?? 0) - (b.parts[index] ?? 0);
    if (difference !== 0) return difference > 0 ? 1 : -1;
  }
  if (a.pre.length === 0 && b.pre.length === 0) return 0;
  if (a.pre.length === 0) return 1;
  if (b.pre.length === 0) return -1;
  const preLength = Math.max(a.pre.length, b.pre.length);
  for (let index = 0; index < preLength; index += 1) {
    const leftPart = a.pre[index];
    const rightPart = b.pre[index];
    if (leftPart === undefined) return -1;
    if (rightPart === undefined) return 1;
    const leftNumber = Number.parseInt(leftPart, 10);
    const rightNumber = Number.parseInt(rightPart, 10);
    const bothNumeric = Number.isFinite(leftNumber) && Number.isFinite(rightNumber);
    if (bothNumeric) {
      if (leftNumber !== rightNumber) return leftNumber > rightNumber ? 1 : -1;
      continue;
    }
    if (leftPart === rightPart) continue;
    return leftPart > rightPart ? 1 : -1;
  }
  return 0;
}
