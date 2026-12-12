import type { KiroAssistantMessage, KiroTurn, KiroUserMessage } from './conversation.ts';

/**
 * Prompt-cache replay.
 *
 * Kiro caches on the first user turn. Clients resend a system prompt with minor changes and a new
 * timestamp each turn; freezing `msg0` per conversation keeps the prefix byte-identical so the cache
 * survives. The volatile timestamp is added to the current turn only, never to the frozen prefix.
 */
interface ReplayEntry {
  start: KiroUserMessage;
  modelId: string;
  lastUsed: number;
}

const MAX_ENTRIES = 1_000;
const TTL_MS = 30 * 60_000;
const store = new Map<string, ReplayEntry>();

function key(connectionId: string | undefined, conversationId: string | undefined): string {
  return `${connectionId ?? ''}:${conversationId ?? ''}`;
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function firstUserIndex(history: KiroTurn[]): number {
  return history.findIndex((turn) => 'userInputMessage' in turn);
}

function hasResults(message: KiroUserMessage): boolean {
  return (message.userInputMessage.userInputMessageContext?.toolResults ?? []).length > 0;
}

export function applyKiroSessionReplay(input: {
  connectionId?: string;
  conversationId?: string;
  modelId: string;
  history: KiroTurn[];
  currentMessage: KiroUserMessage;
}): { history: KiroTurn[]; currentMessage: KiroUserMessage; replayed: boolean } {
  const history = clone(input.history);
  const current = clone(input.currentMessage);
  if (!input.conversationId) return { history, currentMessage: current, replayed: false };

  const storeKey = key(input.connectionId, input.conversationId);
  const existing = store.get(storeKey);
  const index = firstUserIndex(history);

  if (existing && existing.modelId === input.modelId) {
    existing.lastUsed = Date.now();
    const start = clone(existing.start);
    if (index === 0 && !hasResults(history[0] as KiroUserMessage)) {
      history[0] = start;
    } else {
      history.unshift(start);
      if (history.length === 1) history.push({ assistantResponseMessage: { content: '...' } } as KiroAssistantMessage);
    }
    return { history, currentMessage: current, replayed: true };
  }

  const canFreeze = index === 0 && !hasResults(history[0] as KiroUserMessage);
  let start: KiroUserMessage;
  if (canFreeze) {
    start = clone(history[0] as KiroUserMessage);
  } else if (index >= 0) {
    start = { userInputMessage: { content: '', modelId: input.modelId } };
    history.unshift(clone(start));
  } else {
    start = clone(current);
  }
  if (store.size >= MAX_ENTRIES) {
    const oldest = store.keys().next().value;
    if (oldest) store.delete(oldest);
  }
  store.set(storeKey, { start: clone(start), modelId: input.modelId, lastUsed: Date.now() });
  return { history, currentMessage: current, replayed: false };
}

export function clearKiroSessionReplay(): void {
  store.clear();
}

export function sweepKiroSessionReplay(now = Date.now()): void {
  for (const [storeKey, entry] of store) {
    if (now - entry.lastUsed > TTL_MS) store.delete(storeKey);
  }
}
