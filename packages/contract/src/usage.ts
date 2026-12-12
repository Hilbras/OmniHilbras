import { z } from 'zod';

export const usageRecordSchema = z.object({
  requestId: z.string().min(1),
  at: z.string().datetime(),
  providerId: z.string().min(1).optional(),
  model: z.string().min(1).optional(),
  connectionId: z.string().min(1).optional(),
  apiKeyId: z.string().min(1).optional(),
  endpoint: z.string().min(1),
  status: z.number().int().min(100).max(599),
  promptTokens: z.number().int().nonnegative(),
  completionTokens: z.number().int().nonnegative(),
  totalTokens: z.number().int().nonnegative(),
  reasoningTokens: z.number().int().nonnegative().optional(),
  cachedTokens: z.number().int().nonnegative().optional(),
  cacheWriteTokens: z.number().int().nonnegative().optional(),
  costMicroUsd: z.number().int().nonnegative().optional(),
  /** The model id actually sent upstream, when it differs from the requested id. */
  upstreamModel: z.string().min(1).optional(),
  /** Which rate was used: a provider catalog quote, models.dev, the list table or the free rule. */
  costSource: z.enum(['catalog', 'models.dev', 'list-price', 'free']).optional(),
  latencyMs: z.number().int().nonnegative().optional(),
  /** Estimated tokens the token saver removed from this request. */
  savedTokens: z.number().int().nonnegative().optional(),
  /** Bytes removed from the outbound prompt body. */
  savedBytes: z.number().int().nonnegative().optional(),
  /** Per-saver telemetry; management data, not a public model field. */
  compression: z.record(z.string(), z.unknown()).optional(),
  meta: z.record(z.string(), z.unknown()).optional(),
});

export type UsageRecord = z.infer<typeof usageRecordSchema>;

export const usageQuerySchema = z.object({
  from: z.string().datetime().optional(),
  to: z.string().datetime().optional(),
  providerId: z.string().min(1).optional(),
  apiKeyId: z.string().min(1).optional(),
  model: z.string().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(1000).default(100),
  cursor: z.string().optional(),
});

export type UsageQuery = z.infer<typeof usageQuerySchema>;

export const usageListSchema = z.object({
  object: z.literal('list'),
  data: z.array(usageRecordSchema),
  nextCursor: z.string().nullable(),
});
