import { z } from 'zod';

export const anthropicTextBlockSchema = z.object({ type: z.literal('text'), text: z.string() });

export const anthropicImageBlockSchema = z.object({
  type: z.literal('image'),
  source: z.object({
    type: z.literal('base64'),
    media_type: z.string().min(1),
    data: z.string().min(1),
  }),
});

export const anthropicDocumentBlockSchema = z.object({
  type: z.literal('document'),
  source: z.union([
    z.object({
      type: z.literal('base64'),
      media_type: z.string().min(1),
      data: z.string().min(1),
    }),
    z.object({
      type: z.literal('text'),
      media_type: z.literal('text/plain'),
      data: z.string(),
    }),
    z.object({ type: z.literal('url'), url: z.string().min(1) }),
  ]),
  title: z.string().optional(),
  context: z.string().optional(),
  citations: z.object({ enabled: z.boolean().optional() }).optional(),
});

export const anthropicToolUseBlockSchema = z.object({
  type: z.literal('tool_use'),
  id: z.string().min(1),
  name: z.string().min(1),
  input: z.record(z.string(), z.unknown()),
});

export const anthropicToolResultBlockSchema = z.object({
  type: z.literal('tool_result'),
  tool_use_id: z.string().min(1),
  content: z.string().optional(),
  is_error: z.boolean().optional(),
});

export const anthropicContentBlockSchema = z.discriminatedUnion('type', [
  anthropicTextBlockSchema,
  anthropicImageBlockSchema,
  anthropicDocumentBlockSchema,
  anthropicToolUseBlockSchema,
  anthropicToolResultBlockSchema,
]);

export type AnthropicContentBlock = z.infer<typeof anthropicContentBlockSchema>;

export const anthropicMessageSchema = z.object({
  role: z.enum(['user', 'assistant']),
  content: z.union([z.string(), z.array(anthropicContentBlockSchema)]),
});

export const anthropicToolSchema = z.object({
  name: z.string().min(1),
  description: z.string().optional(),
  input_schema: z.record(z.string(), z.unknown()),
});

export const anthropicToolChoiceSchema = z.union([
  z.object({ type: z.enum(['auto', 'any']) }),
  z.object({ type: z.literal('tool'), name: z.string().min(1) }),
]);

export const anthropicMessageRequestSchema = z.object({
  model: z.string().min(1),
  messages: z.array(anthropicMessageSchema).min(1),
  max_tokens: z.number().int().positive(),
  system: z.union([z.string(), z.array(anthropicTextBlockSchema)]).optional(),
  stream: z.boolean().optional(),
  temperature: z.number().min(0).max(1).optional(),
  top_p: z.number().min(0).max(1).optional(),
  stop_sequences: z.array(z.string()).optional(),
  tools: z.array(anthropicToolSchema).optional(),
  tool_choice: anthropicToolChoiceSchema.optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

export type AnthropicMessageRequest = z.infer<typeof anthropicMessageRequestSchema>;

export const anthropicUsageSchema = z.object({
  input_tokens: z.number().int().nonnegative(),
  output_tokens: z.number().int().nonnegative(),
  cache_read_input_tokens: z.number().int().nonnegative().optional(),
  cache_creation_input_tokens: z.number().int().nonnegative().optional(),
});

export const anthropicMessageResponseSchema = z.object({
  id: z.string().min(1),
  type: z.literal('message'),
  role: z.literal('assistant'),
  model: z.string().min(1),
  content: z.array(z.union([anthropicTextBlockSchema, anthropicToolUseBlockSchema])),
  stop_reason: z.enum(['end_turn', 'max_tokens', 'tool_use', 'stop_sequence']).nullable(),
  stop_sequence: z.string().nullable(),
  usage: anthropicUsageSchema,
});

export type AnthropicMessageResponse = z.infer<typeof anthropicMessageResponseSchema>;
