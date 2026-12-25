import type { CompressionTelemetry } from './config.ts';

const counters = {
  requests: 0,
  savedTokens: 0,
  savedBytes: 0,
  savers: new Map<string, { tokens: number; bytes: number; ran: number; skipped: number }>(),
};

/** Cumulative process counters for `/metrics`; the page uses the persisted per-request rows. */
export function observeTokenSaver(telemetry: CompressionTelemetry): void {
  if (Object.keys(telemetry.savers).length === 0) return;
  counters.requests += 1;
  if (telemetry.totalTokensSaved > 0) {
    const names = Object.entries(telemetry.savers)
      .filter(([, entry]) => entry.tokensSaved > 0)
      .map(([id]) => id)
      .join(',');
    console.log(`[token-saver] saved ~${telemetry.totalTokensSaved} tokens via ${names || 'none'}`);
  }
  counters.savedTokens += telemetry.totalTokensSaved;
  counters.savedBytes += telemetry.totalBytesSaved;
  for (const [id, entry] of Object.entries(telemetry.savers)) {
    const current = counters.savers.get(id) ?? { tokens: 0, bytes: 0, ran: 0, skipped: 0 };
    current.tokens += entry.tokensSaved;
    current.bytes += Math.max(0, entry.bytesBefore - entry.bytesAfter);
    if (entry.state === 'skipped') current.skipped += 1;
    else current.ran += 1;
    counters.savers.set(id, current);
  }
}

export function tokenSaverMetrics(): string {
  const lines = [
    '# HELP omnihilbras_token_saver_requests_total Requests where at least one saver reported.',
    '# TYPE omnihilbras_token_saver_requests_total counter',
    `omnihilbras_token_saver_requests_total ${counters.requests}`,
    '# HELP omnihilbras_token_saver_saved_tokens_total Estimated tokens removed.',
    '# TYPE omnihilbras_token_saver_saved_tokens_total counter',
    `omnihilbras_token_saver_saved_tokens_total ${counters.savedTokens}`,
    '# HELP omnihilbras_token_saver_saved_bytes_total Prompt bytes removed.',
    '# TYPE omnihilbras_token_saver_saved_bytes_total counter',
    `omnihilbras_token_saver_saved_bytes_total ${counters.savedBytes}`,
  ];
  for (const [id, entry] of counters.savers) {
    lines.push(
      `omnihilbras_token_saver_saver_tokens_total{saver="${id}"} ${entry.tokens}`,
      `omnihilbras_token_saver_saver_ran_total{saver="${id}"} ${entry.ran}`,
      `omnihilbras_token_saver_saver_skipped_total{saver="${id}"} ${entry.skipped}`,
    );
  }
  return `${lines.join('\n')}\n`;
}
