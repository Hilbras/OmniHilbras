import { z } from 'zod';

export const batchStatusSchema = z.enum(['queued', 'running', 'completed', 'failed', 'cancelled']);

export const batchSchema = z.object({
  id: z.string().min(1),
  status: batchStatusSchema,
  endpoint: z.string().min(1),
  input: z.record(z.string(), z.unknown()),
  output: z.record(z.string(), z.unknown()).nullable().optional(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});

export type Batch = z.infer<typeof batchSchema>;

export const batchInputSchema = z.object({
  endpoint: z.string().min(1),
  input: z.record(z.string(), z.unknown()),
});

export type BatchInput = z.infer<typeof batchInputSchema>;
