/**
 * Store-managed installs.
 *
 * A Snap or Microsoft Store build is updated by its store, not by `electron-updater`. It also gets a
 * data directory the store guarantees across versions: `$SNAP_USER_COMMON` for a snap (not
 * `$SNAP_USER_DATA`, which is revision-scoped) and the packaged `%APPDATA%` location for MSIX.
 * Detecting the channel is a pure function so both rules are testable without Electron.
 */
export function detectStore(env = {}, windowsStore = false) {
  const snapName = typeof env.SNAP_NAME === 'string' ? env.SNAP_NAME.trim() : '';
  if (snapName) {
    // `SNAP_USER_COMMON` persists across revisions; fall back to the revision directory only if
    // snapd did not provide it, so the app still starts in an old or unusual snap environment.
    const commonDir = [env.SNAP_USER_COMMON, env.SNAP_USER_DATA]
      .map((value) => (typeof value === 'string' ? value.trim() : ''))
      .find(Boolean);
    return { kind: 'snap', name: snapName, commonDir };
  }
  if (windowsStore) return { kind: 'microsoft', name: 'Microsoft Store' };
  return { kind: 'none', name: 'direct' };
}

export function storeUpdateReason(store) {
  if (store.kind === 'snap') return 'This snap updates through the Snap Store.';
  if (store.kind === 'microsoft') return 'This build updates through the Microsoft Store.';
  return '';
}
