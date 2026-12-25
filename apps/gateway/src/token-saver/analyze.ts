import type { ChatMessage } from '@omnihilbras/contract';
import { MemoryCcrStore, type SavableMessage } from '@omnihilbras/token-saver';
import type { TokenSaverConfig } from './config.ts';
import { runPipeline } from './pipeline.ts';
import { store } from './state.ts';
import { bytesOf, newCompressionTelemetry, recorder } from './telemetry.ts';

/** Analyse a conversation without storing it or calling a provider. */
export function analyzeTokenSaver(
  messages: ChatMessage[],
  config: TokenSaverConfig,
): {
  beforeBytes: number;
  afterBytes: number;
  tokensSaved: number;
  savers: Array<{
    id: string;
    kind: string;
    state: string;
    bytesBefore: number;
    bytesAfter: number;
    tokensSaved: number;
    detail?: string;
  }>;
} {
  const savable = messages as SavableMessage[];
  const telemetry = newCompressionTelemetry();
  const beforeBytes = bytesOf(savable);
  const storeForAnalysis = new MemoryCcrStore(config.ccrLimit);
  const output = config.enabled
    ? runPipeline(savable, { ...config, historyTrim: config.historyTrim, headroom: undefined }, recorder(telemetry), {
        prompts: true,
        ccr: storeForAnalysis,
      })
    : savable;
  const afterBytes = bytesOf(output);
  return {
    beforeBytes,
    afterBytes,
    tokensSaved: Math.max(0, Math.ceil((beforeBytes - afterBytes) / 4)),
    savers: Object.entries(telemetry.savers).map(([id, entry]) => ({
      id,
      kind: entry.kind,
      state: entry.state,
      bytesBefore: entry.bytesBefore,
      bytesAfter: entry.bytesAfter,
      tokensSaved: entry.tokensSaved,
      ...(entry.detail ? { detail: entry.detail } : {}),
    })),
  };
}

export function retrieveCompressed(id: string): string | undefined {
  return store.get(id)?.content;
}
