import { createQoderAdapter } from '../qoder/adapter.ts';
import type { ProviderAdapter } from '../types.ts';
import { createAnthropicAdapter } from './anthropic.ts';
import { createCodexAdapter } from './codex.ts';
import { createGeminiAdapter } from './gemini.ts';
import { createKiroAdapter } from './kiro.ts';
import { createOpenAICompatibleAdapter } from './openai-compatible.ts';
import { createOpencodeConsoleAdapter } from './opencode-console.ts';
import { createResponsesAdapter } from './responses.ts';

export type WireFamily =
  | 'openai-compatible'
  | 'anthropic-messages'
  | 'gemini'
  | 'responses'
  | 'kiro'
  | 'codex'
  | 'qoder';

/** One adapter per wire family; providers never own an adapter. */
export function createAdapterFor(wire: WireFamily | string | undefined, providerId?: string): ProviderAdapter {
  // OpenCode Console is not a wire: one provider routes each model to the OpenAI, Anthropic or free
  // Zen lane the account config names, so it owns the switch that picks one per request.
  if (providerId === 'opencode-console') return createOpencodeConsoleAdapter();
  if (wire === 'qoder') return createQoderAdapter();
  if (wire === 'anthropic-messages') return createAnthropicAdapter();
  if (wire === 'gemini') return createGeminiAdapter();
  if (wire === 'responses') return createResponsesAdapter();
  if (wire === 'kiro') return createKiroAdapter();
  if (wire === 'codex') return createCodexAdapter();
  return createOpenAICompatibleAdapter();
}
