import { z } from 'zod';

export const authTypeSchema = z.enum(['api-key', 'oauth', 'web-cookie', 'local', 'custom']);

export type AuthType = z.infer<typeof authTypeSchema>;

export const connectionSchema = z
  .object({
    id: z.string().min(1),
    providerId: z.string().min(1),
    label: z.string().min(1),
    authType: authTypeSchema,
    priority: z.number().int().nonnegative(),
    enabled: z.boolean(),
    account: z.string().optional(),
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
  })
  .catchall(z.unknown());

export type Connection = z.infer<typeof connectionSchema>;

export const connectionInputSchema = z.object({
  providerId: z.string().min(1),
  label: z.string().min(1).optional(),
  authType: authTypeSchema,
  priority: z.number().int().nonnegative().optional(),
  enabled: z.boolean().optional(),
  account: z.string().optional(),
  credential: z.record(z.string(), z.unknown()).optional(),
  models: z.array(z.string()).optional(),
});

export type ConnectionInput = z.infer<typeof connectionInputSchema>;

export const connectionListSchema = z.object({
  object: z.literal('list'),
  data: z.array(connectionSchema),
});
