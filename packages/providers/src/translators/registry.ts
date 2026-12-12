/**
 * The translation pairs this gateway actually implements.
 *
 * A pair is declared here only when the code can perform it: inbound client lanes translate into the
 * internal chat shape, and the outbound wires translate that shape to a provider dialect. Nothing in
 * this list claims a capability the adapters do not have.
 */
export interface TranslationPair {
  source: string;
  target: string;
  direction: 'inbound' | 'outbound';
}

export const TRANSLATION_PAIRS: readonly TranslationPair[] = [
  { source: 'openai.chat', target: 'openai.chat', direction: 'inbound' },
  { source: 'anthropic.messages', target: 'openai.chat', direction: 'inbound' },
  { source: 'openai.responses', target: 'openai.chat', direction: 'inbound' },
  { source: 'openai.chat', target: 'openai.chat', direction: 'outbound' },
  { source: 'openai.chat', target: 'anthropic.messages', direction: 'outbound' },
  { source: 'openai.chat', target: 'gemini.generateContent', direction: 'outbound' },
  { source: 'openai.chat', target: 'openai.responses', direction: 'outbound' },
];
