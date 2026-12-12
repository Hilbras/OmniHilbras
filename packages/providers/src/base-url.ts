/**
 * The API base a saved connection actually uses.
 *
 * v4 stored each provider's site origin (`https://api.kilo.ai`, `https://zcode.z.ai`) and appended
 * its own provider-specific path when it made a request. A v5 adapter appends only the wire path
 * (`/chat/completions`, `/messages`), so it needs the manifest's API prefix in the base. Copying a
 * v4 `endpoint` verbatim therefore sent requests to routes the host does not serve: APISIX answered
 * `{"error_msg":"404 Route Not Found"}` and Vercel answered an HTML 404 page.
 *
 * The repair is deliberately narrow. Only an endpoint on the manifest's own origin that lacks the
 * manifest's path is replaced. An endpoint on another origin (a proxy, a local model server) is a
 * deliberate custom base and is always kept; so is a same-origin path that is not a prefix of the
 * manifest path, because that is a path the operator chose.
 */
export function effectiveBaseUrl(manifestBaseUrl: string, endpoint?: string): string {
  const stored = endpoint?.trim();
  if (!stored) return manifestBaseUrl;
  let storedUrl: URL;
  let manifestUrl: URL;
  try {
    storedUrl = new URL(stored);
    manifestUrl = new URL(manifestBaseUrl);
  } catch {
    // A value that is not a URL cannot be repaired here; the adapter will report the failure.
    return stored;
  }
  if (storedUrl.origin !== manifestUrl.origin) return stored;

  const storedPath = storedUrl.pathname.replace(/\/+$/, '');
  const manifestPath = manifestUrl.pathname.replace(/\/+$/, '');
  if (!manifestPath) return stored;
  if (!storedPath) return manifestBaseUrl;
  if (storedPath === manifestPath) return stored;
  // `/api` -> `/api/openrouter` is the v4 shorthand; `/api/other` is the operator's own path.
  if (manifestPath.startsWith(`${storedPath}/`)) return manifestBaseUrl;
  return stored;
}
