import { z } from 'zod';

export const promptSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1).max(120),
  body: z.string(),
  version: z.number().int().positive(),
  active: z.boolean(),
  updatedAt: z.string().datetime(),
});

export type Prompt = z.infer<typeof promptSchema>;

export const promptInputSchema = z.object({
  name: z.string().min(1).max(120),
  body: z.string().min(1),
  activate: z.boolean().optional(),
});

export type PromptInput = z.infer<typeof promptInputSchema>;
