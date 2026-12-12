import { z } from 'zod';

export const responsesContentItemSchema = z.union([
  z.object({ type: z.enum(['input_text', 'output_text']), text: z.string() }),
  z.object({
    type: z.literal('input_image'),
    image_url: z.union([
      z.string().min(1),
      z.object({ url: z.string().min(1), detail: z.enum(['auto', 'low', 'high']).optional() }),
    ]),
    detail: z.enum(['auto', 'low', 'high']).optional(),
  }),
  z.object({
    type: z.literal('input_file'),
    filename: z.string().optional(),
    file_data: z.string().min(1).optional(),
    file_id: z.string().min(1).optional(),
    file_url: z.string().min(1).optional(),
  }),
  z.object({
    type: z.literal('input_audio'),
    input_audio: z.object({ data: z.string().min(1), format: z.string().min(1) }),
  }),
  z.object({
    type: z.literal('input_video'),
    video_url: z.string().min(1),
    processing: z.enum(['agentic', 'static']).optional(),
  }),
]);

export const responsesInputItemSchema = z.object({
  role: z.enum(['user', 'assistant', 'system', 'developer']),
  content: z.union([z.string(), z.array(responsesContentItemSchema)]),
});

export const responsesToolSchema = z.object({
  type: z.literal('function'),
  name: z.string().min(1),
  description: z.string().optional(),
  parameters: z.record(z.string(), z.unknown()),
});

export const responsesRequestSchema = z.object({
  model: z.string().min(1),
  input: z.union([z.string(), z.array(responsesInputItemSchema)]).optional(),
  instructions: z.string().optional(),
  stream: z.boolean().optional(),
  max_output_tokens: z.number().int().positive().optional(),
  temperature: z.number().min(0).max(2).optional(),
  top_p: z.number().min(0).max(1).optional(),
  tools: z.array(responsesToolSchema).optional(),
  tool_choice: z
    .union([z.enum(['auto', 'none', 'required']), z.object({ type: z.literal('function'), name: z.string().min(1) })])
    .optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

export type ResponsesRequest = z.infer<typeof responsesRequestSchema>;

export const responsesUsageSchema = z.object({
  input_tokens: z.number().int().nonnegative(),
  output_tokens: z.number().int().nonnegative(),
  total_tokens: z.number().int().nonnegative(),
});

export const responsesOutputItemSchema = z.union([
  z.object({
    id: z.string().min(1),
    type: z.literal('message'),
    role: z.literal('assistant'),
    status: z.literal('completed'),
    content: z.array(z.object({ type: z.literal('output_text'), text: z.string(), annotations: z.array(z.unknown()) })),
  }),
  z.object({
    id: z.string().min(1),
    type: z.literal('function_call'),
    call_id: z.string().min(1),
    name: z.string().min(1),
    arguments: z.string(),
    status: z.literal('completed'),
  }),
]);

export type ResponsesOutputItem = z.infer<typeof responsesOutputItemSchema>;

export const responsesResponseSchema = z.object({
  id: z.string().min(1),
  object: z.literal('response'),
  created_at: z.number().int().nonnegative(),
  status: z.literal('completed'),
  model: z.string().min(1),
  output: z.array(responsesOutputItemSchema),
  usage: responsesUsageSchema,
});

export type ResponsesResponse = z.infer<typeof responsesResponseSchema>;
