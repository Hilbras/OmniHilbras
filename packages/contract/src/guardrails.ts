import { z } from 'zod';

export const guardrailSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1).max(120),
  policy: z.record(z.string(), z.unknown()),
  enabled: z.boolean(),
  createdAt: z.string().datetime(),
});

export type Guardrail = z.infer<typeof guardrailSchema>;

export const guardrailInputSchema = z.object({
  name: z.string().min(1).max(120),
  policy: z.record(z.string(), z.unknown()),
  enabled: z.boolean().optional(),
});

export type GuardrailInput = z.infer<typeof guardrailInputSchema>;
