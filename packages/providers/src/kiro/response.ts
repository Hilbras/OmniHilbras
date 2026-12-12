import type { ChatCompletionChunk, Usage } from '@omnihilbras/contract';
import type { EventStreamFrame } from './eventstream.ts';

/**
 * EventStream -> OpenAI chunks.
 *
 * The upstream carries its own stop vocabulary and can end a turn in ways that look like success but
 * are not (an ellipsis-only final, a refusal, a cancelled turn). This translator keeps the reason,
 * merges conflicting ones by severity, and throws a named error instead of emitting a fake `stop`.
 */
export class KiroStreamError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, message: string, status = 502) {
    super(message);
    this.name = 'KiroStreamError';
    this.code = code;
    this.status = status;
  }
}

const TRUNCATION_REASONS = new Set(['model_context_window_exceeded', 'max_tokens']);

export function normalizeStopReason(value: unknown): string | null {
  const reason = String(value ?? '')
    .trim()
    .replace(/([a-z])([A-Z])/g, '$1_$2')
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
  if (['endturn', 'end_turn', 'stop', 'stop_sequence'].includes(reason)) return 'end_turn';
  if (['tooluse', 'tool_use', 'tool_calls'].includes(reason)) return 'tool_use';
  if (['maxtokens', 'max_tokens', 'max_output_tokens', 'length'].includes(reason)) return 'max_tokens';
  return reason || null;
}

export type StopDisposition =
  | 'complete'
  | 'tool_use'
  | 'length'
  | 'retryable_protocol_failure'
  | 'terminal_incomplete'
  | 'terminal_refusal'
  | 'unknown_failure';

export function stopDisposition(reason: string | null, hasTools: boolean): StopDisposition {
  if (reason && ['malformed_model_output', 'invalid_model_output'].includes(reason))
    return 'retryable_protocol_failure';
  if (reason && ['cancelled', 'pause_turn', 'model_context_window_exceeded'].includes(reason))
    return 'terminal_incomplete';
  if (reason === 'refusal' || (reason && /(?:content.*filter|guardrail|safety|policy|blocked)/u.test(reason))) {
    return 'terminal_refusal';
  }
  if (reason === 'max_tokens') return hasTools ? 'terminal_incomplete' : 'length';
  if (reason && !['end_turn', 'tool_use'].includes(reason)) return 'unknown_failure';
  if (hasTools || reason === 'tool_use') return 'tool_use';
  if (!reason || reason === 'end_turn') return 'complete';
  return 'unknown_failure';
}

function severity(reason: string | null): number {
  const disposition = stopDisposition(reason, false);
  if (disposition === 'terminal_refusal') return 6;
  if (disposition === 'terminal_incomplete') return 5;
  if (disposition === 'unknown_failure') return 4;
  if (disposition === 'retryable_protocol_failure') return 3;
  if (disposition === 'length') return 2;
  return 1;
}

function mergeStop(current: string | null, incoming: string | null): string | null {
  if (!incoming) return current;
  if (!current) return incoming;
  return severity(incoming) > severity(current) ? incoming : current;
}

interface BufferedTool {
  id: string;
  name: string;
  kind?: 'string' | 'object';
  chunks: string[];
  object?: Record<string, unknown>;
  bytes: number;
}

export class KiroStreamTranslator {
  readonly model: string;
  private readonly id: string;
  private readonly created: number;
  private readonly toolNameMap: Map<string, string>;
  private readonly contextWindow: number;
  private chunkIndex = 0;
  private inThinking = false;
  private stopReason: string | null = null;
  private explicitStop = false;
  private sawToolUse = false;
  private hasText = false;
  private hasReasoning = false;
  private hasCode = false;
  private hasToolCalls = false;
  private totalContentLength = 0;
  private textBuffer = '';
  private tools = new Map<string, BufferedTool>();
  private droppedTools = 0;
  private contextUsagePercentage = 0;
  private sawContextUsage = false;
  private sawMetering = false;
  private credits: { usage: number; unit: string } | null = null;
  private metrics: { input?: number; output?: number; cacheRead?: number; cacheCreate?: number } | null = null;
  private toolCounter = 0;
  private finished = false;

  constructor(options: { model: string; toolNameMap?: Map<string, string>; contextWindow?: number }) {
    this.model = options.model;
    this.id = `chatcmpl-${Date.now()}`;
    this.created = Math.floor(Date.now() / 1000);
    this.toolNameMap = options.toolNameMap ?? new Map();
    this.contextWindow = options.contextWindow ?? 200_000;
  }

  get diagnostics(): {
    stopReason: string | null;
    disposition: StopDisposition;
    hasToolCalls: boolean;
    droppedTools: number;
    contentLength: number;
    credits: { usage: number; unit: string } | null;
  } {
    return {
      stopReason: this.stopReason,
      disposition: stopDisposition(this.stopReason, this.hasToolCalls || this.sawToolUse),
      hasToolCalls: this.hasToolCalls,
      droppedTools: this.droppedTools,
      contentLength: this.totalContentLength,
      credits: this.credits,
    };
  }

  private delta(
    delta: ChatCompletionChunk['choices'][number]['delta'],
    finish?: ChatCompletionChunk['choices'][number]['finish_reason'],
  ): ChatCompletionChunk {
    const withRole = this.chunkIndex === 0 ? { role: 'assistant' as const, ...delta } : delta;
    this.chunkIndex++;
    return {
      id: this.id,
      object: 'chat.completion.chunk',
      created: this.created,
      model: this.model,
      choices: [{ index: 0, delta: withRole, ...(finish === undefined ? {} : { finish_reason: finish }) }],
    };
  }

  private restoreName(name: string): string {
    return this.toolNameMap.get(name) ?? name;
  }

  private stripThinking(content: string): string {
    if (this.inThinking) {
      const end = content.indexOf('</thinking>');
      if (end < 0) return '';
      this.inThinking = false;
      return content.slice(end + '</thinking>'.length).replace(/^\n/u, '');
    }
    const start = content.indexOf('<thinking>');
    if (start < 0) return content;
    const end = content.indexOf('</thinking>', start + '<thinking>'.length);
    if (end < 0) {
      this.inThinking = true;
      return content.slice(0, start);
    }
    return content.slice(0, start) + content.slice(end + '</thinking>'.length).replace(/^\n/u, '');
  }

  private appendTool(input: BufferedTool, value: unknown): void {
    if (value === undefined) return;
    if (typeof value === 'string') {
      if (input.kind && input.kind !== 'string')
        throw new KiroStreamError('invalid_kiro_tool_call', 'Kiro tool input changed fragment type');
      input.kind = 'string';
      input.chunks.push(value);
      input.bytes += Buffer.byteLength(value);
      return;
    }
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      if (input.kind && input.kind !== 'object')
        throw new KiroStreamError('invalid_kiro_tool_call', 'Kiro tool input changed fragment type');
      input.kind = 'object';
      input.object = value as Record<string, unknown>;
      input.bytes = Buffer.byteLength(JSON.stringify(value));
      return;
    }
    throw new KiroStreamError('invalid_kiro_tool_call', 'Kiro tool input must be a JSON object');
  }

  private toolInput(input: BufferedTool): Record<string, unknown> {
    if (!input.kind) throw new KiroStreamError('invalid_kiro_tool_call', 'Kiro tool call is missing input');
    if (input.kind === 'object') return input.object ?? {};
    const parsed = JSON.parse(input.chunks.join('')) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new KiroStreamError('invalid_kiro_tool_call', 'Kiro tool input must be a valid JSON object');
    }
    return parsed as Record<string, unknown>;
  }

  push(frame: EventStreamFrame): ChatCompletionChunk[] {
    const messageType = String(frame.headers[':message-type'] ?? '');
    if (messageType === 'error' || messageType === 'exception') {
      const payload = frame.payload as { message?: string } | null;
      throw new KiroStreamError(
        'kiro_upstream_eventstream_error',
        payload?.message || `Kiro sent an EventStream ${messageType}`,
      );
    }
    const eventType = String(frame.headers[':event-type'] ?? '');
    const payload = (frame.payload ?? {}) as Record<string, unknown>;
    const out: ChatCompletionChunk[] = [];

    if (eventType === 'assistantResponseEvent' && typeof payload.content === 'string') {
      const content = this.stripThinking(payload.content);
      if (content || !this.hasReasoning) {
        this.hasText ||= content.length > 0;
        this.totalContentLength += content.length;
        this.textBuffer += content;
        out.push(this.delta({ content }));
      }
    } else if (eventType === 'reasoningContentEvent') {
      const value = (payload.reasoningContentEvent ?? payload) as Record<string, unknown> | string;
      const content = typeof value === 'string' ? value : String(value.text ?? value.content ?? '');
      if (content) {
        this.hasReasoning = true;
        this.totalContentLength += content.length;
        out.push(this.delta({ reasoning_content: content }));
      }
    } else if (eventType === 'codeEvent' && typeof payload.content === 'string') {
      this.hasCode = true;
      this.totalContentLength += payload.content.length;
      out.push(this.delta({ content: payload.content }));
    } else if (eventType === 'toolUseEvent') {
      this.sawToolUse = true;
      const values = Array.isArray(payload) ? payload : [payload];
      for (const raw of values) {
        const value = raw as { name?: string; toolUseId?: string; input?: unknown };
        const name = typeof value.name === 'string' ? value.name.trim() : '';
        if (!name) throw new KiroStreamError('invalid_kiro_tool_call', 'Kiro toolUseEvent is missing a tool name');
        let id: string;
        if (value.toolUseId === undefined || value.toolUseId === null)
          id = `call_${this.created}_${this.tools.size + 1}`;
        else if (typeof value.toolUseId !== 'string' || !value.toolUseId.trim()) {
          throw new KiroStreamError('invalid_kiro_tool_call', 'Kiro toolUseEvent has an invalid toolUseId');
        } else id = value.toolUseId;
        let tool = this.tools.get(id);
        if (!tool) {
          tool = { id, name, chunks: [], bytes: 0 };
          this.tools.set(id, tool);
        } else if (tool.name !== name) {
          throw new KiroStreamError('invalid_kiro_tool_call', 'Kiro tool name changed between fragments');
        }
        this.appendTool(tool, value.input);
        if (tool.bytes > 4 * 1024 * 1024) {
          throw new KiroStreamError(
            'kiro_integrity_buffer_exceeded',
            'Kiro buffered tool input exceeded the memory bound',
          );
        }
      }
    } else if (eventType === 'messageStopEvent') {
      this.explicitStop = true;
      const reason =
        normalizeStopReason(payload.stopReason ?? payload.stop_reason) || (this.sawToolUse ? 'tool_use' : 'end_turn');
      this.stopReason = mergeStop(this.stopReason, reason);
    } else if (eventType === 'metadataEvent' || eventType === 'MetadataEvent') {
      const metadata = (payload.metadataEvent ?? payload.metadata ?? payload) as {
        stopReason?: unknown;
        stop_reason?: unknown;
      };
      const reason = normalizeStopReason(metadata.stopReason ?? metadata.stop_reason);
      if (reason) {
        this.explicitStop = true;
        this.stopReason = mergeStop(this.stopReason, reason);
      }
    } else if (eventType === 'contextUsageEvent') {
      const percentage = Number(payload.contextUsagePercentage);
      if (Number.isFinite(percentage)) {
        this.contextUsagePercentage = percentage;
        this.sawContextUsage = true;
      }
    } else if (eventType === 'meteringEvent') {
      this.sawMetering = true;
      const metering = (payload.meteringEvent ?? payload) as { usage?: unknown; unit?: unknown };
      const credits = Number(metering.usage);
      if (Number.isFinite(credits)) {
        this.credits = { usage: credits, unit: typeof metering.unit === 'string' ? metering.unit : 'credit' };
      }
    } else if (eventType === 'metricsEvent') {
      const metrics = (payload.metricsEvent ?? payload) as Record<string, unknown>;
      const input = Number(metrics.inputTokens) || 0;
      const output = Number(metrics.outputTokens) || 0;
      const cacheRead = Number(metrics.cacheReadInputTokens ?? metrics.cache_read_input_tokens) || 0;
      const cacheCreate = Number(metrics.cacheCreationInputTokens ?? metrics.cache_creation_input_tokens) || 0;
      if (input || output)
        this.metrics = { input, output, ...(cacheRead ? { cacheRead } : {}), ...(cacheCreate ? { cacheCreate } : {}) };
    }
    return out;
  }

  private usage(): Usage | undefined {
    if (this.metrics) {
      const prompt = this.metrics.input ?? 0;
      const completion = this.metrics.output ?? 0;
      return {
        prompt_tokens: prompt,
        completion_tokens: completion,
        total_tokens: prompt + completion,
        ...(this.metrics.cacheRead ? { cached_tokens: this.metrics.cacheRead } : {}),
        ...(this.metrics.cacheCreate ? { cache_creation_tokens: this.metrics.cacheCreate } : {}),
      };
    }
    if (this.sawMetering && this.sawContextUsage) {
      const completion = this.totalContentLength ? Math.max(1, Math.floor(this.totalContentLength / 4)) : 0;
      const prompt = Math.floor((this.contextUsagePercentage * this.contextWindow) / 100);
      return { prompt_tokens: prompt, completion_tokens: completion, total_tokens: prompt + completion };
    }
    return undefined;
  }

  private emitTools(): ChatCompletionChunk[] {
    const out: ChatCompletionChunk[] = [];
    for (const tool of this.tools.values()) {
      let input: Record<string, unknown>;
      try {
        input = this.toolInput(tool);
        if (tool.name === 'tool_call') {
          if (typeof input.name !== 'string' || !input.name.trim()) {
            throw new KiroStreamError(
              'invalid_kiro_tool_call',
              'Invalid Kiro tool_call payload: missing nested tool name',
            );
          }
          if (!Object.hasOwn(input, 'arguments')) {
            throw new KiroStreamError(
              'invalid_kiro_tool_call',
              'Invalid Kiro tool_call payload: missing nested arguments',
            );
          }
        }
      } catch {
        this.droppedTools++;
        continue;
      }
      const index = this.toolCounter++;
      out.push(
        this.delta({
          tool_calls: [
            {
              index,
              id: tool.id,
              type: 'function',
              function: { name: this.restoreName(tool.name), arguments: '' },
            },
          ],
        }),
      );
      const serialized = JSON.stringify(input);
      out.push(this.delta({ tool_calls: [{ index, function: { arguments: serialized } }] }));
      this.totalContentLength += tool.name.length + serialized.length;
      this.hasToolCalls = true;
    }
    this.tools.clear();
    return out;
  }

  /** The reference retries these three shapes once; they look complete to a status-code check. */
  private retryableShape(): string | null {
    if (this.hasToolCalls || this.sawToolUse) return null;
    const text = this.textBuffer.trim();
    if (text === '...' || text === '…') return 'ellipsis';
    if (text.length > 0 && text.length <= 800) {
      const future =
        /^(?:(?:next|now|then)\b[\s,:-]*)?(?:i(?:'ll| will| am going to| need to)|let me)\s+(?:verify|check|confirm|validate|investigate|trace|continue|follow up|test)\b/iu;
      const result =
        /(?:[:;\n]|[.!?]\s+\S|\b(?:status|checksum|response|deployment)\s+(?:is|are|was|were|matches?|equals?|returned)\b)/iu;
      const chineseFuture =
        /^(?:(?:現在|接著|接下來|下一步)[，,:：\s]*(?:我(?:只)?(?:會|要|將|再)?\s*)?|我只再|我(?:會|要|將)(?:再|重新)?)(?:補|抓取|查|確認|驗證|追|繼續|檢查|測試)/u;
      const chineseResult = /(?:[。！？]\s*\S|(?:版本|狀態|回應|結果|部署|校驗碼)(?:是|為|等於|顯示))/u;
      if (future.test(text) && !result.test(text)) return 'short_final';
      if (chineseFuture.test(text) && !chineseResult.test(text)) return 'short_final';
    }
    return null;
  }

  finish(): ChatCompletionChunk[] {
    if (this.finished) return [];
    this.finished = true;
    const shape = this.retryableShape();
    if (shape === 'ellipsis') throw new KiroStreamError('kiro_ellipsis', 'Kiro ended with only an ellipsis.');
    if (shape === 'short_final') throw new KiroStreamError('kiro_short_final', 'Kiro only announced a future action.');
    // Successful finals still need the text to have reached the caller; textBuffer is only for the
    // shape check above.
    const hasOutput = this.hasText || this.hasReasoning || this.hasCode || this.hasToolCalls || this.sawToolUse;
    const disposition = stopDisposition(this.stopReason, this.hasToolCalls || this.sawToolUse);
    const truncatedAfterOutput =
      disposition === 'terminal_incomplete' &&
      this.stopReason !== null &&
      TRUNCATION_REASONS.has(this.stopReason) &&
      this.chunkIndex > 0;

    if (!truncatedAfterOutput) {
      if (disposition === 'terminal_refusal') {
        throw new KiroStreamError('kiro_terminal_refusal', `Kiro refused the turn (${this.stopReason}).`);
      }
      if (disposition === 'terminal_incomplete') {
        throw new KiroStreamError('kiro_terminal_incomplete', `Kiro ended the turn early (${this.stopReason}).`);
      }
      if (disposition === 'retryable_protocol_failure') {
        throw new KiroStreamError(
          'kiro_retryable_protocol_failure',
          `Kiro reported malformed output (${this.stopReason}).`,
        );
      }
      if (disposition === 'unknown_failure') {
        throw new KiroStreamError(
          'kiro_unknown_stop_reason',
          `Kiro ended with an unknown stop reason (${this.stopReason}).`,
        );
      }
    }
    const out = this.emitTools();
    if (this.stopReason === 'tool_use' && !this.hasToolCalls && !this.hasText && !this.hasReasoning && !this.hasCode) {
      throw new KiroStreamError(
        'invalid_kiro_tool_call',
        'Kiro tool_use stop reason did not include a complete tool call',
      );
    }
    if (!hasOutput && !this.explicitStop) {
      throw new KiroStreamError('kiro_missing_terminal', 'Kiro EventStream ended without model output.');
    }
    const finishReason = truncatedAfterOutput
      ? 'length'
      : this.hasToolCalls
        ? 'tool_calls'
        : disposition === 'length'
          ? 'length'
          : 'stop';
    const finalChunk = this.delta({}, finishReason);
    const usage = this.usage();
    out.push(usage ? { ...finalChunk, usage } : finalChunk);
    return out;
  }
}
