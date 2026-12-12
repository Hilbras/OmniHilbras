import { z } from 'zod';

export const settingsSchema = z
  .object({
    gatewayPort: z.number().int().min(1).max(65535).optional(),
    dashboardPort: z.number().int().min(1).max(65535).optional(),
    requireApiKey: z.boolean().optional(),
    theme: z.enum(['light', 'dark', 'system']).optional(),
    reduceMotion: z.boolean().optional(),
    logRequests: z.boolean().optional(),
    retention: z
      .object({
        usageRecords: z.number().int().positive().optional(),
        spendDays: z.number().int().positive().optional(),
      })
      .optional(),
  })
  .catchall(z.unknown());

export type Settings = z.infer<typeof settingsSchema>;
