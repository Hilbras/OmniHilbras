/**
 * Where the packaged app looks for update metadata.
 *
 * GitHub Releases is the default. `OMNIHILBRAS_UPDATE_FEED_URL` overrides it with a generic feed —
 * the same `latest*.yml` layout on a local static server, an S3 bucket or an internal mirror. The
 * override exists so the updater can be proven without publishing a release; it is also the
 * self-hosted update path.
 *
 * `http` is loopback-only. An update feed is executable content: allowing plain HTTP to a remote
 * host would let anything on the network choose what the app installs. Localhost is the one case
 * where there is no network between the app and the feed.
 */

const LOOPBACK = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

/**
 * Validate the value and return the feed origin, or `undefined` when it is not set.
 *
 * Throws with a message naming the variable so `checkForUpdates` can publish the reason instead of
 * silently falling back to GitHub.
 */
export function updateFeed(raw, envName = 'OMNIHILBRAS_UPDATE_FEED_URL') {
  const value = typeof raw === 'string' ? raw.trim() : '';
  if (!value) return undefined;

  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${envName} must be an absolute URL.`);
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new Error(`${envName} must use https (http is allowed only for loopback).`);
  }
  if (url.protocol === 'http:' && !LOOPBACK.has(url.hostname)) {
    throw new Error(`${envName} must use https; plain http is allowed only for localhost.`);
  }
  if (url.username || url.password) {
    throw new Error(`${envName} must not contain credentials.`);
  }
  if (url.hash) {
    throw new Error(`${envName} must not contain a fragment.`);
  }
  return url.toString().replace(/\/+$/, '');
}
