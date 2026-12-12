import { z } from 'zod';

export const modelCapabilitySchema = z.enum([
  'chat',
  'streaming',
  'tools',
  'vision',
  'files',
  'reasoning',
  'embeddings',
  'images',
  'audio',
  'video',
  'search',
  'rerank',
  'responses',
]);

export type ModelCapability = z.infer<typeof modelCapabilitySchema>;

export const modelPricingSchema = z.object({
  input_per_million_usd: z.number().nonnegative().optional(),
  output_per_million_usd: z.number().nonnegative().optional(),
});

export const modelSchema = z
  .object({
    id: z.string().min(1),
    object: z.literal('model'),
    created: z.number().int().nonnegative().optional(),
    owned_by: z.string().min(1),
    provider: z.string().min(1).optional(),
    context_window: z.number().int().positive().optional(),
    max_output_tokens: z.number().int().positive().optional(),
    pricing: modelPricingSchema.optional(),
    capabilities: z.array(modelCapabilitySchema).optional(),
  })
  .catchall(z.unknown());

export type Model = z.infer<typeof modelSchema>;

export const modelListSchema = z.object({
  object: z.literal('list'),
  data: z.array(modelSchema),
});

export type ModelList = z.infer<typeof modelListSchema>;
