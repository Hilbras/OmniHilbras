/**
 * Per-model corrections for providers whose published catalog overstates what a model can do.
 *
 * NVIDIA NIM's `/v1/models` answers `context_window` and `supports_tools` for only a few models;
 * the rest carry no facts, so `/v1/models` fell back to the generic defaults (tools + a 1M window
 * from models.dev) for models that in practice are chat-only at 128k. Clients then picked them for
 * agent loops, sent 200k-token prompts and got plain chat back. The table mirrors the verified
 * capability rows the 9router gateway shipped for NVIDIA.
 *
 * The override is applied wherever a model's facts are read: the probe that persists them, the
 * gateway route that builds `modelMeta`, and the router that serves `/v1/models` and `oh/auto`.
 */

export interface ModelOverride {
  /** Context window in tokens when the provider does not publish a usable one. */
  contextLength?: number;
  /** The parameters the model actually accepts; `tools` is absent for a chat-only model. */
  supportedParameters?: string[];
}

const CHAT_ONLY = ['temperature', 'top_p', 'max_tokens', 'stream'];

const OVERRIDES: Readonly<Record<string, Readonly<Record<string, ModelOverride>>>> = {
  nvidia: {
    // Nemotron chat-only rows: they reason and stream, but do not run a reliable tool loop.
    'nvidia/nemotron-3.5-lightning-30b-a3b': { contextLength: 128_000, supportedParameters: CHAT_ONLY },
    'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning': { contextLength: 128_000, supportedParameters: CHAT_ONLY },
    'nvidia/nemotron-3-ultra-550b-a55b': { contextLength: 128_000, supportedParameters: CHAT_ONLY },
    'nvidia/nemotron-3.5-super-vl-120b-a12b': { contextLength: 128_000 },
    'nvidia/nemotron-3.5-decision-8b': { contextLength: 128_000 },
    'nvidia/nemotron-3.5-bolt-e4b': { contextLength: 128_000 },
    // Guard / translation rows: no function tools at all.
    'nvidia/llama-3.1-nemotron-safety-guard-8b-v3': { contextLength: 128_000, supportedParameters: CHAT_ONLY },
    'nvidia/llama-3.1-nemoguard-8b-topic-control': { contextLength: 128_000, supportedParameters: CHAT_ONLY },
    'nvidia/riva-translate-4b-instruct-v2': { contextLength: 128_000, supportedParameters: CHAT_ONLY },
    // Aggregator rows NVIDIA resells: chat-only reasoning models.
    'minimaxai/minimax-m3.1-flash': { supportedParameters: CHAT_ONLY },
    'z-ai/glm-5.3-flash': { contextLength: 200_000, supportedParameters: CHAT_ONLY },
    'poolside/laguna-xs-2.1': { contextLength: 200_000 },
  },
};

/** The override for one model, or undefined when the catalog facts are trusted as published. */
export function modelOverride(providerId: string | undefined, modelId: string | undefined): ModelOverride | undefined {
  if (!providerId || !modelId) return undefined;
  return OVERRIDES[providerId]?.[modelId];
}

/** Merge one model's override into its metadata record; the input is returned when none applies. */
export function applyModelOverride(
  providerId: string | undefined,
  modelId: string | undefined,
  meta: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  const override = modelOverride(providerId, modelId);
  if (!override) return meta;
  return {
    ...(meta ?? {}),
    ...(override.contextLength === undefined ? {} : { contextLength: override.contextLength }),
    ...(override.supportedParameters === undefined ? {} : { supportedParameters: override.supportedParameters }),
  };
}

/**
 * Apply every override for a provider to a whole `modelMeta` map. Models the catalog never
 * described still get a row, so the corrected facts reach clients that only know those models.
 */
export function applyProviderModelOverrides(
  providerId: string | undefined,
  meta: Record<string, Record<string, unknown>> | undefined,
): Record<string, Record<string, unknown>> | undefined {
  if (!providerId) return meta;
  const table = OVERRIDES[providerId];
  if (!table) return meta;
  const result: Record<string, Record<string, unknown>> = { ...(meta ?? {}) };
  for (const modelId of Object.keys(table)) {
    result[modelId] = applyModelOverride(providerId, modelId, result[modelId]) ?? {};
  }
  return result;
}
