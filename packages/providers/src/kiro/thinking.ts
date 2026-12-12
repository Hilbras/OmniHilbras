/**
 * Kiro thinking / effort mapping.
 *
 * Two upstream mechanisms exist. Legacy models turn reasoning on with a magic prompt prefix; newer
 * Claude and GPT models take a native effort field and reject the prefix. The model id decides which
 * one is used, never the client's shape.
 */
const DEFAULT_BUDGET = 16_000;
const MAX_BUDGET = 32_000;

const EFFORT_BUDGET: Record<string, number> = {
  minimal: 1_024,
  low: 2_048,
  medium: 8_192,
  high: 16_384,
  xhigh: 24_576,
  max: 32_000,
};

export const KIRO_AGENTIC_PROMPT = `# CRITICAL: CHUNKED WRITE PROTOCOL (MANDATORY)

You MUST follow these rules for ALL file operations. Violation causes server timeouts and task failure.

## ABSOLUTE LIMITS
- **MAXIMUM 350 LINES** per single write/edit operation - NO EXCEPTIONS
- **RECOMMENDED 300 LINES** or less for optimal performance
- **NEVER** write entire files in one operation if >300 lines

## MANDATORY CHUNKED WRITE STRATEGY
1. Write an initial chunk of 250-300 lines.
2. Append remaining content in 250-300 line chunks.
3. Use surgical edits for existing files; never rewrite a whole file to change a few lines.

Multiple small operations are faster and more reliable than one large operation.`.trim();

type LooseBody = {
  reasoning_effort?: string;
  reasoning?: { effort?: string };
  output_config?: { effort?: string };
  thinking?: { budget_tokens?: number; effort?: string; type?: string };
};

function clampBudget(value: number | undefined): number | null {
  if (!value || !Number.isFinite(value)) return null;
  return Math.max(1, Math.min(MAX_BUDGET, Math.floor(value)));
}

function claudeVersion(model: string): { major: number; minor: number | null } | null {
  const normalized = model.toLowerCase().replace(/-/g, '.');
  const match = normalized.match(/(?:^|[/.])claude(?:[/.][a-z]+)*[/.](\d+)(?:[/.](\d+))?(?:[/.]|$)/);
  if (!match) return null;
  return { major: Number(match[1]), minor: match[2] === undefined ? null : Number(match[2]) };
}

function isGpt56(model: string): boolean {
  return /(?:^|[/.])gpt[/.]5[/.]6(?:[/.]|$)/.test(model.toLowerCase().replace(/-/g, '.'));
}

/** Native effort is rejected on 4.5 and older; 4.6 lacks xhigh. */
function effortPath(model: string): 'reasoning' | 'output_config' | null {
  if (isGpt56(model)) return 'reasoning';
  if (!model.toLowerCase().includes('claude')) return null;
  const version = claudeVersion(model);
  if (!version) return null;
  const { major, minor } = version;
  const dateSuffix = minor !== null && minor >= 1000;
  if (major < 4 || (major === 4 && (minor === null || minor <= 5 || dateSuffix))) return null;
  return 'output_config';
}

function lacksXhigh(model: string): boolean {
  const version = claudeVersion(model);
  return !version || (version.major === 4 && version.minor !== null && version.minor <= 6);
}

function rawEffort(body: LooseBody): string | null {
  const effort = body.output_config?.effort ?? body.reasoning_effort ?? body.reasoning?.effort ?? body.thinking?.effort;
  if (typeof effort !== 'string') return null;
  const value = effort.toLowerCase();
  if (value === 'none' || value === 'off' || value === 'disabled') return 'disabled';
  return value;
}

export interface KiroThinkingPlan {
  /** Legacy `<thinking_mode>` prefix, or empty when native effort is used. */
  promptPrefix: string;
  additionalModelRequestFields?: Record<string, unknown>;
  budget?: number;
  effort?: string;
}

/**
 * Resolve the client's intent against the upstream model.
 *
 * `thinkingFlag` is true when the public id carried `-thinking`; that is the only way to request
 * reasoning on a model whose client shape says nothing about it.
 */
export function planKiroThinking(body: LooseBody, upstreamModel: string, thinkingFlag: boolean): KiroThinkingPlan {
  const path = effortPath(upstreamModel);
  const effort = rawEffort(body);
  if (effort === 'disabled') return { promptPrefix: '' };

  // A `-thinking` id without an explicit effort is the reference's legacy path: the prompt tag,
  // even on a model that also supports native effort. Explicit effort chooses the native field.
  const explicit = effort !== null && effort !== 'disabled';
  if (!explicit && !thinkingFlag) return { promptPrefix: '' };
  if (!explicit && thinkingFlag) {
    return {
      promptPrefix: `<thinking_mode>enabled</thinking_mode>\n<max_thinking_length>${DEFAULT_BUDGET}</max_thinking_length>`,
      budget: DEFAULT_BUDGET,
    };
  }

  if (path === 'reasoning') {
    const mapped = effort === 'max' ? 'xhigh' : effort;
    if (!mapped || !['low', 'medium', 'high', 'xhigh'].includes(mapped)) return { promptPrefix: '' };
    return { promptPrefix: '', additionalModelRequestFields: { reasoning: { effort: mapped } }, effort: mapped };
  }

  if (path === 'output_config') {
    const requested = effort;
    if (!requested) return { promptPrefix: '' };
    const mapped = requested === 'xhigh' && lacksXhigh(upstreamModel) ? 'high' : requested;
    if (!['low', 'medium', 'high', 'xhigh', 'max'].includes(mapped)) return { promptPrefix: '' };
    return {
      promptPrefix: '',
      additionalModelRequestFields: {
        thinking: { type: 'adaptive', display: 'summarized' },
        output_config: { effort: mapped },
      },
      effort: mapped,
    };
  }

  // Legacy models: a prompt tag is the only control. It is emitted when the client asked for
  // reasoning, a per-request budget was supplied, or the public id carried `-thinking`.
  const explicitBudget = clampBudget(body.thinking?.budget_tokens);
  const wants = explicitBudget !== null || effort !== null || thinkingFlag;
  if (!wants) return { promptPrefix: '' };
  const mapped = effort && effort !== 'disabled' ? (EFFORT_BUDGET[effort] ?? DEFAULT_BUDGET) : null;
  const budget = explicitBudget ?? mapped ?? DEFAULT_BUDGET;
  return {
    promptPrefix: `<thinking_mode>enabled</thinking_mode>\n<max_thinking_length>${budget}</max_thinking_length>`,
    budget,
  };
}
