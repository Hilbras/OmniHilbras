import { MemoryCcrStore, type SavableMessage } from '@omnihilbras/token-saver';
import { bytesOf } from './telemetry.ts';

/** The process-wide reversible-compression store and the cache-safe conversation sessions. */
export const store = new MemoryCcrStore(500);
export const sessions = new Map<
  string,
  { at: number; original: SavableMessage[]; forwarded: SavableMessage[]; bytes: number }
>();
const SESSION_LIMIT = 100;
const SESSION_BYTES_LIMIT = 64 * 1024 * 1024;
const SESSION_ENTRY_BYTES_LIMIT = 32 * 1024 * 1024;

export function pruneSessions(ttlMs: number): void {
  const now = Date.now();
  for (const [key, entry] of sessions) {
    if (now - entry.at > ttlMs) sessions.delete(key);
  }
  while (sessions.size > SESSION_LIMIT) {
    const oldest = sessions.keys().next().value;
    if (oldest === undefined) break;
    sessions.delete(oldest);
  }
  let total = 0;
  for (const entry of sessions.values()) total += entry.bytes;
  while (total > SESSION_BYTES_LIMIT) {
    const oldest = sessions.keys().next().value;
    if (oldest === undefined) break;
    total -= sessions.get(oldest)?.bytes ?? 0;
    sessions.delete(oldest);
  }
}

export function storeSession(key: string, original: SavableMessage[], forwarded: SavableMessage[]): void {
  const bytes = bytesOf(original) + bytesOf(forwarded);
  if (bytes > SESSION_ENTRY_BYTES_LIMIT) {
    sessions.delete(key);
    return;
  }
  const previous = sessions.get(key);
  if (previous) sessions.delete(key);
  let total = bytes;
  for (const entry of sessions.values()) total += entry.bytes;
  while (total > SESSION_BYTES_LIMIT) {
    const oldest = sessions.keys().next().value;
    if (oldest === undefined) break;
    total -= sessions.get(oldest)?.bytes ?? 0;
    sessions.delete(oldest);
  }
  sessions.set(key, { at: Date.now(), original, forwarded, bytes });
}

export function resetTokenSaverSessions(): void {
  sessions.clear();
}

export function retrievalStats(): { entries: number } {
  return { entries: store.size() };
}
