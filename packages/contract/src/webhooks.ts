import { z } from 'zod';

export const webhookSchema = z.object({
  id: z.string().min(1),
  url: z.string().url(),
  events: z.array(z.string().min(1)),
  enabled: z.boolean(),
  createdAt: z.string().datetime(),
});

export type Webhook = z.infer<typeof webhookSchema>;

export const webhookInputSchema = z.object({
  url: z
    .string()
    .url()
    .refine((value) => value.startsWith('https://'), 'webhook URLs must use https'),
  events: z.array(z.string().min(1)).min(1),
  secret: z.string().min(16).optional(),
  enabled: z.boolean().optional(),
});

export type WebhookInput = z.infer<typeof webhookInputSchema>;
