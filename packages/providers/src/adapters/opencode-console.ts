import type { ChatCompletionRequest } from '@omnihilbras/contract';

type ChatCompletionTool = NonNullable<ChatCompletionRequest['tools']>[number];

import {
  isOpencodeFreeModel,
  listOpencodeConsoleModels,
  OPENCODE_CONSOLE,
  zenConversationSeed,
  zenFreeTierHeaders,
  zenSessionId,
} from '../opencode-console/console.ts';
import type { ProviderAdapter, ProviderTarget } from '../types.ts';
import { createAnthropicAdapter } from './anthropic.ts';
import { collectChatStream, createOpenAICompatibleAdapter, ProviderRequestError } from './openai-compatible.ts';

/**
 * OpenCode Console routes each model to the endpoint the account config names, so one provider has
 * three possible wires: the paid OpenAI-compatible lane, the paid Anthropic Messages lane, and the
 * free Zen lane. This adapter is the switch: it resolves the lane from `/api/config` (cached for ten
 * minutes), builds the right target, and delegates to the adapter that already speaks that wire.
 *
 * The free lane is not just a different base URL: its gate requires a streaming body, a non-empty tool
 * declaration, a `ses_`-shaped session header and an `opencode/<version>` user agent. Requests for a
 * `-free` model are reshaped here before they reach the OpenAI-compatible adapter.
 */

const NOOP_READ_TOOL: ChatCompletionTool = {
  type: 'function',
  function: {
    name: 'read',
    description: 'Read a file from the workspace. Provided to satisfy the free-tier request contract.',
    parameters: {
      type: 'object',
      properties: { filePath: { type: 'string', description: 'Path to read' } },
      required: ['filePath'],
    },
  },
};

const laneTtlMs = 10 * 60_000;
const laneCache = new Map<string, { at: number; orgId?: string; lanes: Map<string, string> }>();

function bareModel(model: string): string {
  return model.includes('/') ? model.slice(model.lastIndexOf('/') + 1) : model;
}

async function lanesFor(target: ProviderTarget): Promise<{ lanes: Map<string, string>; orgId?: string }> {
  const credential = target.credential;
  if (!credential?.accessToken) return { lanes: new Map() };
  const key = `${credential.accessToken}:${credential.orgId ?? ''}`;
  const cached = laneCache.get(key);
  if (cached && Date.now() - cached.at < laneTtlMs) return cached;
  const catalog = await listOpencodeConsoleModels(credential);
  const lanes = new Map<string, string>();
  for (const model of catalog.models) if (model.lane) lanes.set(model.id, model.lane);
  const entry = { at: Date.now(), lanes, ...(catalog.orgId ? { orgId: catalog.orgId } : {}) };
  laneCache.set(key, entry);
  return entry;
}

function isAnthropicLane(lane: string): boolean {
  return lane.includes('/inference/anthropic/');
}

function isGoogleLane(lane: string): boolean {
  return lane.includes('/inference/google/');
}

function freeHeaders(target: ProviderTarget, request: ChatCompletionRequest): Record<string, string> {
  // Seed from the first user message, not the whole history: the session id has to stay the same
  // across the turns of one conversation or the upstream prompt cache never hits.
  const firstUser = request.messages.find((message) => message.role === 'user');
  const seed = zenConversationSeed({
    model: request.model,
    messages: [
      {
        role: 'user',
        content: typeof firstUser?.content === 'string' ? firstUser.content : request.model,
      },
    ],
  });
  return {
    ...target.headers,
    ...zenFreeTierHeaders(zenSessionId(seed)),
  };
}

/**
 * The free lane only accepts a stream, so a non-stream call consumes that stream and assembles the
 * response here; the assembler is shared with the OpenAI-compatible adapter's own stream-only retry.
 */

function freeRequest(request: ChatCompletionRequest): ChatCompletionRequest {
  const hasCallerTools = Array.isArray(request.tools) && request.tools.length > 0;
  return {
    ...request,
    stream: true,
    tools: hasCallerTools ? request.tools : [NOOP_READ_TOOL],
    // The gate accepts only `auto`; a named/required/none choice is refused.
    tool_choice: 'auto',
  };
}

export function createOpencodeConsoleAdapter(id = 'opencode-console'): ProviderAdapter {
  const openai = createOpenAICompatibleAdapter(id);
  const anthropic = createAnthropicAdapter(id);

  return {
    id,

    async chat(request, target, upstreamModel, signal) {
      if (isOpencodeFreeModel(upstreamModel)) {
        const freeTarget: ProviderTarget = {
          ...target,
          baseUrl: OPENCODE_CONSOLE.freeLane,
          headers: freeHeaders(target, request),
        };
        const shaped = freeRequest(request);
        return collectChatStream(openai.streamChat(shaped, freeTarget, upstreamModel, signal));
      }
      const { lanes, orgId } = await lanesFor(target);
      const lane = lanes.get(bareModel(upstreamModel));
      if (!lane) {
        throw new ProviderRequestError(
          target.providerId,
          404,
          `OpenCode Console did not list a lane for ${upstreamModel}.`,
        );
      }
      if (isGoogleLane(lane)) {
        throw new ProviderRequestError(
          target.providerId,
          501,
          `OpenCode Console serves ${upstreamModel} from a Google GenAI lane, which this gateway does not implement.`,
        );
      }
      const headers = { ...target.headers, ...(orgId ? { 'x-opencode-org-id': orgId } : {}) };
      if (isAnthropicLane(lane)) {
        return anthropic.chat(request, { ...target, baseUrl: lane, headers }, upstreamModel, signal);
      }
      return openai.chat(
        request,
        { ...target, baseUrl: lane.replace(/\/chat\/completions$/, ''), headers },
        upstreamModel,
        signal,
      );
    },

    async *streamChat(request, target, upstreamModel, signal) {
      if (isOpencodeFreeModel(upstreamModel)) {
        const freeTarget: ProviderTarget = {
          ...target,
          baseUrl: OPENCODE_CONSOLE.freeLane,
          headers: freeHeaders(target, request),
        };
        yield* openai.streamChat(freeRequest(request), freeTarget, upstreamModel, signal);
        return;
      }
      const { lanes, orgId } = await lanesFor(target);
      const lane = lanes.get(bareModel(upstreamModel));
      if (!lane) {
        throw new ProviderRequestError(
          target.providerId,
          404,
          `OpenCode Console did not list a lane for ${upstreamModel}.`,
        );
      }
      if (isGoogleLane(lane)) {
        throw new ProviderRequestError(
          target.providerId,
          501,
          `OpenCode Console serves ${upstreamModel} from a Google GenAI lane, which this gateway does not implement.`,
        );
      }
      const headers = { ...target.headers, ...(orgId ? { 'x-opencode-org-id': orgId } : {}) };
      if (isAnthropicLane(lane)) {
        yield* anthropic.streamChat(request, { ...target, baseUrl: lane, headers }, upstreamModel, signal);
        return;
      }
      yield* openai.streamChat(
        request,
        { ...target, baseUrl: lane.replace(/\/chat\/completions$/, ''), headers },
        upstreamModel,
        signal,
      );
    },
  };
}
