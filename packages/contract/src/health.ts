import { z } from 'zod';

export const healthSchema = z
  .object({
    service: z.literal('omnihilbras-gateway'),
    build: z.object({
      version: z.string().min(1),
      commit: z.string().optional(),
    }),
    status: z.enum(['ok', 'degraded']),
    uptimeMs: z.number().nonnegative(),
  })
  .catchall(z.unknown());

export type Health = z.infer<typeof healthSchema>;
