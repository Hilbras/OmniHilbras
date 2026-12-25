import {
  compressMessages,
  countMessageTokens,
  injectCaveman,
  injectPonytail,
  injectSystemPrompt,
  type MemoryCcrStore,
  type SavableMessage,
  shortenToolResults,
  trimHistory,
} from '@omnihilbras/token-saver';
import type { TokenSaverConfig } from './config.ts';
import { store } from './state.ts';
import { bytesOf, type Recorder } from './telemetry.ts';

/** One pass of the configured savers over a message list. No persistence of its own. */
export function runPipeline(
  messages: readonly SavableMessage[],
  config: TokenSaverConfig,
  record: Recorder,
  options: { prompts: boolean; ccr?: MemoryCcrStore },
): SavableMessage[] {
  const ccr = options.ccr ?? store;
  let output: SavableMessage[] = [...messages];

  // 1. Always-on tool shortener.
  const shortened = shortenToolResults(output);
  if (shortened.changed > 0) {
    output = shortened.messages;
    // Both figures are tool-result bytes only. Using the whole conversation as `bytesBefore` would
    // count every untouched user/system byte as "saved" (accounting v1's defect).
    const savedTokens = Math.ceil((shortened.bytesBefore - shortened.bytesAfter) / 4);
    record('tool-shortener', 'tool', 'ran', {
      tokensSaved: savedTokens,
      bytesBefore: shortened.bytesBefore,
      bytesAfter: shortened.bytesAfter,
    });
  }

  // 2. RTK + generic content compression. Error results stay untouched.
  const compressed = compressMessages(output, {
    rtk: config.rtk,
    generic: config.generic,
    compressCode: config.code,
    protectRecent: config.protectRecent,
    targetRatio: config.targetRatio,
    compressSystem: config.compressSystem,
    compressUsers: config.compressUsers,
    reversible: config.reversible,
    ccr,
    ccrLimit: config.ccrLimit,
    minChars: config.minChars,
    maxStringChars: config.maxStringChars,
    maxArrayItems: config.maxArrayItems,
  });
  output = compressed.value as SavableMessage[];
  if (compressed.stats.savedTokens > 0) {
    for (const route of compressed.stats.routes) {
      const id =
        route.strategy.startsWith('git-') ||
        [
          'grep',
          'find',
          'ls',
          'tree',
          'dedup-log',
          'smart-truncate',
          'read-numbered',
          'search-list',
          'build-output',
        ].includes(route.strategy)
          ? `rtk:${route.strategy}`
          : route.strategy;
      // A saver reports its own content's bytes. Repeating the whole conversation's size per route
      // multiplied the byte total by the number of matches (accounting v1's second defect).
      record(id, route.kind, 'ran', {
        tokensSaved: Math.max(0, route.originalTokens - route.compressedTokens),
        ...(route.originalBytes === undefined ? {} : { bytesBefore: route.originalBytes }),
        ...(route.compressedBytes === undefined ? {} : { bytesAfter: route.compressedBytes }),
      });
    }
  }

  // 3. Optional whole-turn history trim. It only removes old turns, never a partial one.
  if (config.historyTrim) {
    const beforeTrim = bytesOf(output);
    const beforeTrimTokens = countMessageTokens(output);
    const trimmed = trimHistory(output, {
      maxInputTokens: config.historyTrim.maxInputTokens,
      keepRecent: config.historyTrim.keepRecent,
      ccr,
      reversible: config.reversible,
    });
    if (trimmed.trimmed > 0) {
      output = trimmed.messages;
      const afterTrim = bytesOf(output);
      record('history-trim', 'text', 'ran', {
        tokensSaved: Math.max(0, beforeTrimTokens - trimmed.trimmedTokens),
        bytesBefore: beforeTrim,
        bytesAfter: afterTrim,
      });
    }
  }

  // 4. Output-shaping prompts.
  if (options.prompts) {
    if (config.caveman?.enabled) {
      const beforePrompt = bytesOf(output);
      output = injectCaveman(output, config.caveman.level);
      record('caveman', 'prompt', 'ran', {
        bytesBefore: beforePrompt,
        bytesAfter: bytesOf(output),
        detail: config.caveman.level,
      });
    }
    if (config.ponytail?.enabled) {
      const beforePrompt = bytesOf(output);
      output = injectPonytail(output, config.ponytail.level);
      record('ponytail', 'prompt', 'ran', {
        bytesBefore: beforePrompt,
        bytesAfter: bytesOf(output),
        detail: config.ponytail.level,
      });
    }
    if (config.customPrompt?.enabled && config.customPrompt.text.trim()) {
      const beforePrompt = bytesOf(output);
      output = injectSystemPrompt(output, config.customPrompt.text);
      record('custom-prompt', 'prompt', 'ran', {
        bytesBefore: beforePrompt,
        bytesAfter: bytesOf(output),
        detail: `${config.customPrompt.text.trim().length} chars`,
      });
    }
  }

  return output;
}
