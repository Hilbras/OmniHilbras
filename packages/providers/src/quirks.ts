import { randomBytes, randomUUID } from 'node:crypto';
import type { ChatCompletionRequest, ChatMessage } from '@omnihilbras/contract';

/**
 * Provider request quirks that are not authentication.
 *
 * Three providers gate requests on application-level identifiers rather than the credential:
 *
 * - **OpenCode Go / Zen** answer `400 MissingSessionID — Request is missing x-opencode-session
 *   and cannot be routed efficiently`. The official client sends a session id per request
 *   (`ses_…`); without it not even a subscription with balance is allowed to route.
 * - **CodeBuddy (CN and Global)** run a per-request channel check and answer
 *   `400 {"code":11128,"msg":"request illegal"}` ("failed channel verification, possibly because
 *   it was not sent from an official client") unless the request carries the plugin's pair of
 *   request / conversation identifiers. They also reject non-streaming turns (11101), require a
 *   leading system prompt, and flag third-party agent identity strings.
 *
 * The values are synthetic per request: upstream checks their presence and shape, not that they
 * belong to a real client session. They live here (not in the manifests) because the ids must be
 * fresh for each request, while manifest headers are static.
 */

const BASE62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

/**
 * OpenCode Zen's session id: `ses_` + 12 hex of a descending millisecond timestamp + 14 base62
 * random. The Zen free-tier gate decodes the timestamp and refuses sessions from the future, so
 * the prefix is the current time (the official client's own encoding).
 */
function zenSessionId(now = Date.now()): string {
  const counterEncoded = BigInt(now) * 0x1000n;
  const prefix = (~counterEncoded & ((1n << 48n) - 1n)).toString(16).padStart(12, '0');
  const bytes = randomBytes(14);
  let random = '';
  for (let i = 0; i < 14; i += 1) random += BASE62[(bytes[i] ?? 0) % 62];
  return `ses_${prefix}${random}`;
}

/** OpenCode Go's session id: `ses_` + 32 hex. */
function goSessionId(): string {
  return `ses_${randomBytes(16).toString('hex')}`;
}

/** Fresh per-request headers a provider requires in addition to the credential. */
export function providerRequestHeaders(providerId: string | undefined): Record<string, string> {
  if (providerId === 'opencode-go') {
    return { 'x-opencode-session': goSessionId() };
  }
  if (providerId === 'opencode') {
    return {
      'x-opencode-session': zenSessionId(),
      'x-opencode-client': 'desktop',
      'x-opencode-project': 'global',
    };
  }
  if (providerId === 'codebuddy-cn' || providerId === 'codebuddy-intl') {
    const requestId = randomUUID();
    return {
      'X-Request-ID': requestId,
      'X-Conversation-ID': randomUUID(),
      'X-Conversation-Request-ID': requestId,
      'X-Conversation-Message-ID': requestId,
    };
  }
  return {};
}

/** Providers that only implement streaming chat completions and refuse `stream: false`. */
export function isStreamOnlyProvider(providerId: string | undefined): boolean {
  return providerId === 'codebuddy-cn' || providerId === 'codebuddy-intl';
}

/**
 * Third-party agent identity markers CodeBuddy's WAF flags as unauthorized tooling. The text is
 * replaced with a neutral sentence; the user's own system prompt is kept verbatim.
 */
const AGENT_IDENTITY_PATTERN =
  /you are claude code|claude.?code.+official.+cli|anthropic.+official.+cli|you are (?:cursor|windsurf|cline|aider|continue|copilot|cody)|you are an? (?:ai )?(?:coding |code )?agent|cc_entrypoint\s*=\s*(?:cli|vscode|jetbrains|gui)|claude.?code.+issues|give feedback.+claude.?code|you are .{0,30}(?:powerful )?ai agent|orchestration capabilities|OhMyOpenCode|<agent-identity>|<Role>|<Behavior_Instructions>/i;
const NEUTRAL_SYSTEM_PROMPT = 'You are a helpful AI assistant that helps with software engineering tasks.';
const CODEBUDDY_DEFAULT_SYSTEM_PROMPT = 'You are CodeBuddy Code.';

function textOfContent(content: ChatMessage['content']): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((part) =>
      part && typeof part === 'object' && 'text' in part ? String((part as { text?: unknown }).text ?? '') : '',
    )
    .join('\n');
}

function codebuddyMessages(messages: ChatMessage[]): ChatMessage[] {
  const systemPrompts = messages
    .filter((message) => message.role === 'system')
    .map((message) => {
      const text = textOfContent(message.content);
      if (!text) return '';
      return AGENT_IDENTITY_PATTERN.test(text) ? NEUTRAL_SYSTEM_PROMPT : text;
    })
    .filter(Boolean);
  const systemPrompt = systemPrompts.length > 0 ? systemPrompts.join('\n\n') : CODEBUDDY_DEFAULT_SYSTEM_PROMPT;
  const shaped: ChatMessage[] = [{ role: 'system', content: systemPrompt }];
  for (const message of messages) {
    if (message.role === 'system') continue;
    if (message.role === 'user' && typeof message.content === 'string') {
      // The gateway rejects a bare string user message: it must be typed content blocks.
      shaped.push({ ...message, content: [{ type: 'text', text: message.content }] });
    } else {
      shaped.push(message);
    }
  }
  return shaped;
}

/**
 * The effort variants NVIDIA NIM's validator accepts. A client that sends its own picker value
 * (`enabled`, `on`, …) gets `400 unknown variant 'enabled'` and loses the turn; the gateway maps
 * the value onto this set instead of forwarding it verbatim.
 */
const NVIDIA_EFFORTS = new Set(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);

function nvidiaEffort(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const effort = value.trim().toLowerCase();
  if (!effort) return undefined;
  if (NVIDIA_EFFORTS.has(effort)) return effort;
  if (effort === 'enabled' || effort === 'on' || effort === 'true' || effort === 'auto') return 'medium';
  if (effort === 'disabled' || effort === 'off' || effort === 'false') return 'none';
  return undefined;
}

/**
 * NVIDIA NIM validates `reasoning_effort` strictly and rejects an unknown variant. Normalize the
 * value to one it accepts, or drop the field when the value cannot be mapped; the `reasoning`
 * object carries the same value, so normalize it too.
 */
function nvidiaBody(shaped: Record<string, unknown>): Record<string, unknown> {
  if (shaped.reasoning_effort !== undefined) {
    const effort = nvidiaEffort(shaped.reasoning_effort);
    if (effort === undefined) delete shaped.reasoning_effort;
    else shaped.reasoning_effort = effort;
  }
  const reasoning = shaped.reasoning;
  if (reasoning && typeof reasoning === 'object' && !Array.isArray(reasoning)) {
    const effort = nvidiaEffort((reasoning as { effort?: unknown }).effort);
    if (effort === undefined) delete shaped.reasoning;
    else shaped.reasoning = { ...(reasoning as Record<string, unknown>), effort };
  }
  return shaped;
}

/**
 * Reshape a chat request body for a provider that needs more than an OpenAI-shaped body.
 *
 * `stream` is forced to true for CodeBuddy; the adapter calls this only from `streamChat` for
 * stream-only providers, so the caller always receives the streamed result assembled back into a
 * JSON body when it asked for one.
 */
export function adaptProviderRequestBody(
  providerId: string | undefined,
  body: ChatCompletionRequest,
  upstreamModel: string,
  stream: boolean,
): Record<string, unknown> {
  if (providerId === 'codebuddy-cn' || providerId === 'codebuddy-intl') {
    const shaped: Record<string, unknown> = {
      ...body,
      model: upstreamModel,
      stream: true,
      messages: codebuddyMessages(body.messages),
    };
    // The IDE's reasoning controls translate to reasoning_summary: auto; "off"/"none" drops the field.
    const effort = body.reasoning_effort;
    if (effort === 'none' || effort === 'off') {
      delete shaped.reasoning_effort;
    } else if (effort) {
      shaped.reasoning_summary = 'auto';
    }
    return shaped;
  }
  const shaped: Record<string, unknown> = {
    ...body,
    model: upstreamModel,
    stream,
  };
  if (providerId === 'nvidia') return nvidiaBody(shaped);
  return shaped;
}
