import { z } from 'zod';

export const apiKeyRoleSchema = z.enum(['owner', 'operator', 'viewer']);

export type ApiKeyRole = z.infer<typeof apiKeyRoleSchema>;

export const apiKeySchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  prefix: z.string().min(1),
  role: apiKeyRoleSchema,
  budgetMicroUsd: z.number().int().nonnegative().optional(),
  allowlist: z.array(z.string()).optional(),
  createdAt: z.string().datetime(),
  revokedAt: z.string().datetime().nullable().optional(),
});

export type ApiKey = z.infer<typeof apiKeySchema>;

export const apiKeyCreateRequestSchema = z.object({
  name: z.string().min(1).max(120),
  role: apiKeyRoleSchema.optional(),
  budgetMicroUsd: z.number().int().nonnegative().optional(),
  allowlist: z.array(z.string()).optional(),
});

export type ApiKeyCreateRequest = z.infer<typeof apiKeyCreateRequestSchema>;

export const apiKeyCreateResponseSchema = z.object({
  key: apiKeySchema,
  secret: z.string().min(24),
});

export type ApiKeyCreateResponse = z.infer<typeof apiKeyCreateResponseSchema>;

export const apiKeyListSchema = z.object({
  object: z.literal('list'),
  data: z.array(apiKeySchema),
});
