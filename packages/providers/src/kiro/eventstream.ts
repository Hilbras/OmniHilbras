/**
 * AWS EventStream framing.
 *
 * A frame is `[total u32][headers u32][prelude crc32][headers][payload][message crc32]`. Both CRCs
 * are checked and every length is bounded: a truncated frame that is accepted becomes a truncated
 * model answer, which is worse than a visible failure.
 */
export const EVENTSTREAM_MAX_MESSAGE_BYTES = 16 * 1024 * 1024;
export const EVENTSTREAM_MAX_HEADERS_BYTES = 128 * 1024;

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ (value & 1 ? 0xedb88320 : 0);
  return value >>> 0;
});

export function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = (CRC_TABLE[(crc ^ byte) & 0xff] ?? 0) ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

export type EventStreamHeader = string | boolean | number | Uint8Array;

export interface EventStreamFrame {
  headers: Record<string, EventStreamHeader>;
  payload: unknown;
}

const decoder = new TextDecoder();

export function parseEventFrame(frame: Uint8Array): EventStreamFrame {
  if (frame.byteLength < 16) throw new Error('AWS EventStream frame is shorter than 16 bytes');
  const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
  const totalLength = view.getUint32(0, false);
  const headersLength = view.getUint32(4, false);
  if (totalLength !== frame.byteLength) throw new Error('AWS EventStream frame length does not match its prelude');
  if (
    totalLength > EVENTSTREAM_MAX_MESSAGE_BYTES ||
    headersLength > EVENTSTREAM_MAX_HEADERS_BYTES ||
    headersLength > totalLength - 16
  ) {
    throw new Error('AWS EventStream frame bounds are invalid');
  }
  if (view.getUint32(8, false) !== crc32(frame.subarray(0, 8))) {
    throw new Error('AWS EventStream prelude CRC mismatch');
  }
  if (view.getUint32(totalLength - 4, false) !== crc32(frame.subarray(0, totalLength - 4))) {
    throw new Error('AWS EventStream message CRC mismatch');
  }

  const headers: Record<string, EventStreamHeader> = Object.create(null);
  const names = new Set<string>();
  let offset = 12;
  const headerEnd = offset + headersLength;
  const need = (count: number): void => {
    if (offset + count > headerEnd) throw new Error('AWS EventStream header exceeds its declared bounds');
  };

  while (offset < headerEnd) {
    need(1);
    const nameLength = frame[offset++] ?? 0;
    need(nameLength + 1);
    const name = decoder.decode(frame.subarray(offset, offset + nameLength));
    offset += nameLength;
    if (names.has(name)) throw new Error(`AWS EventStream contains duplicate header: ${name}`);
    names.add(name);
    const type = frame[offset++] ?? 0;
    if (type === 0 || type === 1) headers[name] = type === 0;
    else if (type === 2) {
      need(1);
      headers[name] = view.getInt8(offset);
      offset += 1;
    } else if (type === 3) {
      need(2);
      headers[name] = view.getInt16(offset, false);
      offset += 2;
    } else if (type === 4) {
      need(4);
      headers[name] = view.getInt32(offset, false);
      offset += 4;
    } else if (type === 5 || type === 8) {
      need(8);
      offset += 8;
    } else if (type === 6 || type === 7) {
      need(2);
      const valueLength = view.getUint16(offset, false);
      offset += 2;
      need(valueLength);
      const bytes = frame.subarray(offset, offset + valueLength);
      headers[name] = type === 7 ? decoder.decode(bytes) : bytes;
      offset += valueLength;
    } else if (type === 9) {
      need(16);
      offset += 16;
    } else {
      throw new Error(`AWS EventStream header ${name} has unknown type ${type}`);
    }
  }

  const payloadBytes = frame.subarray(headerEnd, totalLength - 4);
  if (payloadBytes.byteLength === 0) return { headers, payload: null };
  const payloadText = decoder.decode(payloadBytes);
  if (!payloadText.trim()) return { headers, payload: null };
  try {
    return { headers, payload: JSON.parse(payloadText) };
  } catch (error) {
    throw new Error(`AWS EventStream payload is not valid JSON (${error instanceof Error ? error.message : ''})`);
  }
}

/** Incremental decoder: frames may split across chunks or several may share one. */
export class EventStreamDecoder {
  private buffer = new Uint8Array(0);

  push(chunk: Uint8Array): EventStreamFrame[] {
    const combinedLength = this.buffer.byteLength + chunk.byteLength;
    if (combinedLength > EVENTSTREAM_MAX_MESSAGE_BYTES) {
      throw new Error('AWS EventStream buffered bytes exceed the protocol bound');
    }
    if (this.buffer.byteLength === 0) this.buffer = new Uint8Array(chunk);
    else {
      const joined = new Uint8Array(combinedLength);
      joined.set(this.buffer);
      joined.set(chunk, this.buffer.byteLength);
      this.buffer = joined;
    }

    const frames: EventStreamFrame[] = [];
    while (this.buffer.byteLength >= 12) {
      const view = new DataView(this.buffer.buffer, this.buffer.byteOffset, this.buffer.byteLength);
      if (view.getUint32(8, false) !== crc32(this.buffer.subarray(0, 8))) {
        throw new Error('AWS EventStream prelude CRC mismatch');
      }
      const totalLength = view.getUint32(0, false);
      const headersLength = view.getUint32(4, false);
      if (
        totalLength < 16 ||
        totalLength > EVENTSTREAM_MAX_MESSAGE_BYTES ||
        headersLength > EVENTSTREAM_MAX_HEADERS_BYTES ||
        headersLength > totalLength - 16
      ) {
        throw new Error('AWS EventStream frame bounds are invalid');
      }
      if (this.buffer.byteLength < totalLength) break;
      const frame = this.buffer.slice(0, totalLength);
      this.buffer = this.buffer.slice(totalLength);
      frames.push(parseEventFrame(frame));
    }
    return frames;
  }

  get remaining(): number {
    return this.buffer.byteLength;
  }

  finish(): void {
    if (this.buffer.byteLength > 0) throw new Error('AWS EventStream ended with a truncated frame');
  }
}

/** Test/fixture helper; the request path never emits EventStream. */
export function encodeEventFrame(headers: Record<string, string> = {}, payload: unknown = null): Uint8Array {
  const encoder = new TextEncoder();
  const chunks = Object.entries(headers).map(([name, value]) => {
    const nameBytes = encoder.encode(name);
    const valueBytes = encoder.encode(String(value));
    const chunk = new Uint8Array(1 + nameBytes.length + 1 + 2 + valueBytes.length);
    const view = new DataView(chunk.buffer);
    let offset = 0;
    chunk[offset++] = nameBytes.length;
    chunk.set(nameBytes, offset);
    offset += nameBytes.length;
    chunk[offset++] = 7;
    view.setUint16(offset, valueBytes.length, false);
    offset += 2;
    chunk.set(valueBytes, offset);
    return chunk;
  });
  const headersLength = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const payloadBytes = payload === null ? new Uint8Array(0) : encoder.encode(JSON.stringify(payload));
  const totalLength = 16 + headersLength + payloadBytes.length;
  const frame = new Uint8Array(totalLength);
  const view = new DataView(frame.buffer);
  view.setUint32(0, totalLength, false);
  view.setUint32(4, headersLength, false);
  view.setUint32(8, crc32(frame.subarray(0, 8)), false);
  let offset = 12;
  for (const chunk of chunks) {
    frame.set(chunk, offset);
    offset += chunk.length;
  }
  frame.set(payloadBytes, offset);
  view.setUint32(totalLength - 4, crc32(frame.subarray(0, totalLength - 4)), false);
  return frame;
}
