/**
 * The wire types the dashboard reads from the gateway, kept here instead of importing the old
 * Kernel package.
 *
 * These are the exact shapes v4's `Kernel/API/src/core/connections.ts` published through
 * `@omnihilbras/kernel-api/public`; only the Node-only implementation was dropped. A type costs
 * nothing at runtime, and the dashboard must not depend on the gateway's source tree.
 */

export type ProviderId = string;

/** Provider-stated capabilities, e.g. `tools` or `reasoning`. */
export type ProviderCapabilities = Record<string, unknown> & {
  tools?: boolean;
  reasoning?: boolean;
  vision?: boolean;
  pdf?: boolean;
  audioInput?: boolean;
  videoInput?: boolean;
};

/**
 * What a provider's catalog said about one model. Every field is optional because catalogs differ:
 * an absent field is not a zero, and the UI renders the absence honestly.
 */
export type ModelMeta = {
  /** The provider's own wire id, when it differs from the public id this entry is keyed by. */
  u?: string;
  /** Display name. */
  n?: string;
  /** Context window in tokens. */
  c?: number;
  /** Maximum output tokens the provider stated. */
  mo?: number;
  /** Declared input modalities, e.g. `['text', 'image']`. */
  i?: readonly string[];
  /** Declared output modalities. */
  o?: readonly string[];
  /** Per 1M tokens in `modelMetaPriceOrder`. A `null` slot means the dimension was not stated. */
  p?: readonly (number | null)[];
  /** Provider description of the model. */
  d?: string;
  /** Alternate ids the provider publishes. */
  a?: readonly string[];
  /** Release date, knowledge cutoff and expiry, when published. */
  cr?: string;
  kc?: string;
  ex?: string;
  /** Provider-stated capabilities. */
  cp?: ProviderCapabilities;
  /** Provider's model_type when published. */
  mt?: string;
  /** Provider's own status, canonical name and tokenizer. */
  st?: string;
  cs?: string;
  tk?: string;
  /** Parameter names the provider says it accepts. */
  sp?: readonly string[];
  /** Reasoning shape the provider published. */
  rs?: { de?: boolean; ma?: boolean; eff?: string; efforts?: readonly string[] };
  /** `provider`, `static-catalog` or `heuristic` — a heuristic fact is labelled as one. */
  src?: string;
};

/** Everything a provider's catalog told us, keyed by model id. */
export type ModelMetaMap = Record<string, ModelMeta>;

/** The four prices, in the order `ModelMeta.p` stores them. */
export const modelMetaPriceOrder = ['inputPer1M', 'outputPer1M', 'cacheReadPer1M', 'cacheWritePer1M'] as const;

export type QuotaTier = 'paid' | 'cheap' | 'free';

/** A saved account, as the gateway publishes it. */
export type ConnectionRecord = {
  id: string;
  providerId: ProviderId;
  name: string;
  endpoint: string;
  priority: number;
  proxyPool: string;
  enabled: boolean;
  quotaTier?: QuotaTier;
  modelPolicy?: string;
  modelIds?: string[];
  customModelIds?: string[];
  modelMeta?: ModelMetaMap;
  catalogRefreshedAt?: string;
  hasCredential?: boolean;
  createdAt?: string;
  updatedAt?: string;
};

export type ConnectionInput = {
  id?: string;
  providerId: ProviderId;
  name: string;
  endpoint: string;
  priority: number;
  proxyPool: string;
  enabled?: boolean;
  quotaTier?: QuotaTier;
  workspaceId?: string;
  credentialFingerprint?: string;
  modelPolicy?: string;
  modelIds?: string[];
  customModelIds?: string[];
  providers?: ProviderId[];
  credentialConnectionId?: string;
  modelMeta?: ModelMetaMap;
  catalogRefreshedAt?: string;
  resilience?: Record<string, unknown>;
  responsibility?: { owner?: string; purpose?: string };
};
