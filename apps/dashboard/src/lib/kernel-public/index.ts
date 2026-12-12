/**
 * The v4 `@omnihilbras/kernel-api/public` surface, rebuilt locally for the v5 dashboard.
 *
 * v4's frontend imported exactly these presentation helpers and types from the Kernel. v5 keeps
 * the same pages and the same imports, so the alias in `vite.config.ts` points that specifier at
 * this file. Nothing here reaches a provider or a transport: it is types and pure formatting.
 */

export type {
  ConnectionInput,
  ConnectionRecord,
  ModelMeta,
  ModelMetaMap,
} from './connections';

export {
  applyModelFilters,
  contextLabel,
  contextOptions,
  defaultModelFilters,
  filterAvailability,
  type ModelFacets,
  type ModelFilterState,
  modelFacets,
  priceLabel,
} from './modelFilters';
export { providerSlug, qualifiedModelId } from './provider-slugs';

/**
 * The cookie a ChatGPT Web session is exported under.
 *
 * A constant, not provider logic, but it belongs here for the same reason as a slug: the gateway
 * tells a user which cookie to copy, and the dashboard must name the same one.
 */
export const CHATGPT_WEB_SESSION_COOKIE = '__Secure-next-auth.session-token';

/** The one provider description, shared with the dashboard catalogue and the tool capability table. */
export { PROVIDER_MANIFESTS, type ProviderManifest } from './provider-manifests';
