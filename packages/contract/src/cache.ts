import { z } from 'zod';

export const cacheEntrySchema = z.object({
  key: z.string().min(1),
  expiresAt: z.string().datetime().nullable(),
  createdAt: z.string().datetime(),
});

export type CacheEntry = z.infer<typeof cacheEntrySchema>;

export const cachePutSchema = z.object({
  value: z.string().min(1),
  ttlSeconds: z.number().int().positive().max(2_592_000).optional(),
});

export type CachePut = z.infer<typeof cachePutSchema>;
