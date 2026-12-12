import { z } from 'zod';

export const mcpTransportSchema = z.enum(['stdio', 'http']);

export const mcpServerSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1).max(120),
  transport: mcpTransportSchema,
  config: z.record(z.string(), z.unknown()),
  enabled: z.boolean(),
  createdAt: z.string().datetime(),
});

export type McpServer = z.infer<typeof mcpServerSchema>;

export const mcpServerInputSchema = z.object({
  name: z.string().min(1).max(120),
  transport: mcpTransportSchema,
  config: z.record(z.string(), z.unknown()),
  enabled: z.boolean().optional(),
});

export type McpServerInput = z.infer<typeof mcpServerInputSchema>;
