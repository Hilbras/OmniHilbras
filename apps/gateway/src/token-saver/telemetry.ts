import type { SavableMessage } from '@omnihilbras/token-saver';
import type { CompressionTelemetry } from './config.ts';

export function bytesOf(messages: readonly SavableMessage[]): number {
  try {
    return Buffer.byteLength(JSON.stringify(messages), 'utf8');
  } catch {
    return 0;
  }
}

export function newCompressionTelemetry(): CompressionTelemetry {
  return { accounting: 2, totalTokensSaved: 0, totalBytesSaved: 0, savers: {} };
}

export type Recorder = (
  id: string,
  kind: string,
  state: 'ran' | 'skipped',
  figure?: {
    tokensSaved?: number;
    bytesBefore?: number;
    bytesAfter?: number;
    detail?: string;
  },
) => void;

export function recorder(telemetry: CompressionTelemetry): Recorder {
  return (id, kind, state, figure = {}) => {
    const entry = telemetry.savers[id] ?? {
      kind,
      state,
      tokensSaved: 0,
      bytesBefore: 0,
      bytesAfter: 0,
    };
    entry.state = state;
    entry.tokensSaved += Math.max(0, figure.tokensSaved ?? 0);
    if (figure.bytesBefore !== undefined) entry.bytesBefore += Math.max(0, figure.bytesBefore);
    if (figure.bytesAfter !== undefined) entry.bytesAfter += Math.max(0, figure.bytesAfter);
    if (figure.detail) entry.detail = figure.detail;
    telemetry.savers[id] = entry;
    telemetry.totalTokensSaved += Math.max(0, figure.tokensSaved ?? 0);
    telemetry.totalBytesSaved += Math.max(0, (figure.bytesBefore ?? 0) - (figure.bytesAfter ?? 0));
  };
}
