/**
 * The dashboard is one React Router mounted at /dashboard. These are router
 * paths (used with `Link`/`navigate`), not full URLs.
 */
export const dashboardRoutes = {
  /**
   * There is no overview route, and there was one: a page with no data source at all, showing a
   * hardcoded request history behind a range selector that changed a hardcoded number. `/` and the
   * catch-all redirect here instead, because this page shows what the operator actually has.
   *
   * The honest way to point at work that does not exist yet is the shell's disabled "soon" entry, and
   * the shell already had three: Usage, Request log, Settings — which is exactly what the fabricated
   * pages were pretending to provide. The nav said they were missing; the pages invented them anyway.
   */
  providers: '/providers',
  /** Virtual models: one `oh/` id across several saved accounts. */
  models: '/models',
  routing: '/routing',
  keys: '/keys',
  /**
   * Added in 1.64.0, with the page and with the gateway's usage store.
   *
   * This route was listed in the README as if it existed for several releases, and `tests/documentation-counts.test.js`
   * caught it when the page actually landed — which is the guard doing exactly its job: a documented route
   * that 404s reads as a bug in the app, and a reader cannot tell it from one that was never built.
   *
   * The nav entry existed the whole time as a disabled "soon" item, so the shell was honest and the README
   * was not.
   */
  usage: '/usage',
  /** Added in 1.65.0, with `GET /v1/settings` — see `SettingsPage.tsx`. */
  settings: '/settings',
  /** Added in 1.81.0, with `GET /v1/logs/stream` — see `LogsPage.tsx`. */
  logs: '/logs',
  /** Operator stores the gateway actually serves; each page reads only that route's list. */
  mitm: '/mitm',
  proxyPools: '/proxy-pools',
  tunnels: '/tunnels',
  skills: '/skills',
  /**
   * Outbound MCP servers — the ones whose tools reach providers. Not `/v1/mcp` (this gateway as an MCP
   * server) and not `/v1/mcp/plugins` (the browser bridge): those are inbound surfaces. Added with
   * `GET|PUT|POST|DELETE /v1/mcp/servers` and the gateway-side tool loop.
   */
  mcp: '/mcp',
  /** Read-only inventory of the source→target format pairs from `GET /v1/translators`. */
  translators: '/translators',
  /**
   * A snippet configurator built only from `GET /v1/settings` and `GET /v1/keys`. The gateway publishes
   * no per-tool configuration route, so there is nothing here to write back and no key value to show.
   */
  cliTools: '/cli-tools',
  /** Versioned prompt content, appendix-only. */
  prompts: '/prompts',
  /** Build provenance and the honest limits of this installation. */
  about: '/about',
  /**
   * Whole-workspace passphrase-encrypted export/import. Moved out of `/about` so the one destructive
   * control in the dashboard sits on its own page rather than under build provenance.
   */
  backup: '/backup',
  /** What the context saver actually measured, from `GET /v1/token-saver/stats`. */
  tokenSaver: '/token-saver',
} as const;

export function providerRoute(providerId: string) {
  return `/providers/${encodeURIComponent(providerId)}`;
}

/**
 * A provider's own usage tab, added in 1.84.0.
 *
 * A **real sub-route** rather than a query string or local state, so it can be linked to and survives a
 * reload. The provider page reads it to decide which tab is showing, and the README documents it — the guard
 * in `tests/documentation-counts.test.js` checks both, so a route added here without a line there fails.
 */
export function providerUsageRoute(providerId: string) {
  return `${providerRoute(providerId)}/usage`;
}
