import { z } from 'zod';

export const chatRoleSchema = z.enum(['system', 'user', 'assistant', 'tool']);

const textPartSchema = z.object({
  type: z.literal('text'),
  text: z.string(),
});

const imagePartSchema = z.object({
  type: z.literal('image_url'),
  image_url: z.object({
    url: z.string().min(1),
    detail: z.enum(['auto', 'low', 'high']).optional(),
  }),
});

/** A document or arbitrary attachment. `file_data` is a data URL (OpenRouter/OpenAI) or an HTTP URL. */
const filePartSchema = z.object({
  type: z.literal('file'),
  file: z.object({
    filename: z.string().optional(),
    file_data: z.string().min(1).optional(),
    file_id: z.string().min(1).optional(),
    file_url: z.string().min(1).optional(),
  }),
});

/** Base64 audio plus its container format (`wav`, `mp3`, `ogg`, …). */
const audioPartSchema = z.object({
  type: z.literal('input_audio'),
  input_audio: z.object({
    data: z.string().min(1),
    format: z.string().min(1),
  }),
});

/** Video by public URL or data URL; `processing` is a Gemini-only hint on OpenRouter. */
const videoPartSchema = z.object({
  type: z.literal('video_url'),
  video_url: z.object({
    url: z.string().min(1),
    processing: z.enum(['agentic', 'static']).optional(),
  }),
});

export const contentPartSchema = z.discriminatedUnion('type', [
  textPartSchema,
  imagePartSchema,
  filePartSchema,
  audioPartSchema,
  videoPartSchema,
]);

export type ContentPart = z.infer<typeof contentPartSchema>;

export const toolCallSchema = z.object({
  id: z.string().min(1),
  type: z.literal('function'),
  function: z.object({
    name: z.string().min(1),
    arguments: z.string(),
  }),
});

export type ToolCall = z.infer<typeof toolCallSchema>;

export const chatMessageSchema = z.object({
  role: chatRoleSchema,
  content: z
    .union([z.string(), z.array(contentPartSchema)])
    .nullable()
    .optional(),
  name: z.string().optional(),
  tool_call_id: z.string().optional(),
  tool_calls: z.array(toolCallSchema).optional(),
});

export type ChatMessage = z.infer<typeof chatMessageSchema>;

export const toolDefinitionSchema = z.object({
  type: z.literal('function'),
  function: z.object({
    name: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/),
    description: z.string().optional(),
    parameters: z.record(z.string(), z.unknown()),
  }),
});

export const toolChoiceSchema = z.union([
  z.enum(['auto', 'none', 'required']),
  z.object({
    type: z.literal('function'),
    function: z.object({ name: z.string().min(1) }),
  }),
]);

export const chatCompletionRequestSchema = z.object({
  model: z.string().min(1),
  messages: z.array(chatMessageSchema).min(1),
  stream: z.boolean().optional(),
  temperature: z.number().min(0).max(2).optional(),
  top_p: z.number().min(0).max(1).optional(),
  max_tokens: z.number().int().positive().optional(),
  max_completion_tokens: z.number().int().positive().optional(),
  stop: z.union([z.string(), z.array(z.string())]).optional(),
  tools: z.array(toolDefinitionSchema).optional(),
  tool_choice: toolChoiceSchema.optional(),
  response_format: z
    .object({
      type: z.enum(['text', 'json_object', 'json_schema']),
      json_schema: z.record(z.string(), z.unknown()).optional(),
    })
    .optional(),
  metadata: z.record(z.string(), z.string()).optional(),
  user: z.string().optional(),
  /**
   * Reasoning controls from the OpenAI-compatible and Anthropic-shaped lanes. Kept on the request
   * so a wire adapter can map them; providers that have no such concept simply ignore them.
   */
  reasoning_effort: z.string().nullable().optional(),
  reasoning: z.object({ effort: z.string().nullable().optional() }).optional(),
  thinking: z
    .object({
      type: z.string().optional(),
      budget_tokens: z.number().int().positive().optional(),
      effort: z.string().nullable().optional(),
    })
    .optional(),
  output_config: z.object({ effort: z.string().nullable().optional() }).optional(),
});

export type ChatCompletionRequest = z.infer<typeof chatCompletionRequestSchema>;

export const usageSchema = z.object({
  prompt_tokens: z.number().int().nonnegative(),
  completion_tokens: z.number().int().nonnegative(),
  total_tokens: z.number().int().nonnegative(),
  reasoning_tokens: z.number().int().nonnegative().optional(),
  cached_tokens: z.number().int().nonnegative().optional(),
  cache_creation_tokens: z.number().int().nonnegative().optional(),
});

export type Usage = z.infer<typeof usageSchema>;

export const chatChoiceSchema = z.object({
  index: z.number().int().nonnegative(),
  message: z.object({
    role: z.literal('assistant'),
    content: z.string().nullable(),
    reasoning_content: z.string().optional(),
    tool_calls: z.array(toolCallSchema).optional(),
  }),
  finish_reason: z.enum(['stop', 'length', 'tool_calls', 'content_filter']).nullable(),
});

export const chatCompletionResponseSchema = z.object({
  id: z.string().min(1),
  object: z.literal('chat.completion'),
  created: z.number().int().nonnegative(),
  model: z.string().min(1),
  choices: z.array(chatChoiceSchema),
  usage: usageSchema.optional(),
});

export type ChatCompletionResponse = z.infer<typeof chatCompletionResponseSchema>;

/**
 * A streaming tool-call delta: the id/name arrive once, then argument fragments accumulate by
 * `index`. This is the OpenAI streaming shape, which is not the same as a complete ToolCall.
 */
export const toolCallDeltaSchema = z.object({
  // Optional because a complete (non-streaming) ToolCall is also valid in a delta; streaming
  // producers always send it so fragments can be grouped.
  index: z.number().int().nonnegative().optional(),
  id: z.string().optional(),
  type: z.literal('function').optional(),
  function: z
    .object({
      name: z.string().optional(),
      arguments: z.string().optional(),
    })
    .optional(),
});

export type ToolCallDelta = z.infer<typeof toolCallDeltaSchema>;

export const chatDeltaSchema = z.object({
  role: z.literal('assistant').optional(),
  content: z.string().optional(),
  reasoning_content: z.string().optional(),
  tool_calls: z.array(toolCallDeltaSchema).optional(),
});

export const chatCompletionChunkSchema = z.object({
  id: z.string().min(1),
  object: z.literal('chat.completion.chunk'),
  created: z.number().int().nonnegative(),
  model: z.string().min(1),
  choices: z.array(
    z.object({
      index: z.number().int().nonnegative(),
      delta: chatDeltaSchema,
      finish_reason: z.enum(['stop', 'length', 'tool_calls', 'content_filter']).nullable().optional(),
    }),
  ),
  usage: usageSchema.optional(),
});

export type ChatCompletionChunk = z.infer<typeof chatCompletionChunkSchema>;

export const SSE_DONE = '[DONE]' as const;
