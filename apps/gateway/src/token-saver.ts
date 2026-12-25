/**
 * The token saver runtime: config, pipeline, cache-safe sessions, Headroom seam, the adapter wrapper,
 * analysis and metrics. The implementation is split under `./token-saver/`.
 */

export { analyzeTokenSaver, retrieveCompressed } from './token-saver/analyze.ts';
export {
  type CompressionTelemetry,
  DEFAULT_TOKEN_SAVER,
  type HistoryTrimConfig,
  resolveTokenSaverConfig,
  type SaverEntry,
  sanitize,
  type TokenSaverConfig,
  validateTokenSaverConfig,
} from './token-saver/config.ts';
export { headroomHealth } from './token-saver/headroom.ts';
export { observeTokenSaver, tokenSaverMetrics } from './token-saver/metrics.ts';
export { autoConversationKey, conversationIdFrom, type TokenSaverOptions, wrapAdapter } from './token-saver/prepare.ts';
export { resetTokenSaverSessions, retrievalStats } from './token-saver/state.ts';
export { newCompressionTelemetry } from './token-saver/telemetry.ts';
