import { z } from 'zod';

export const aiCapabilities = z.array(z.string().max(64)).max(20);
export const aiHealth = z.object({
  status: z.literal('ready'),
  service: z.string().min(1).max(64),
  version: z.string().min(1).max(40),
  capabilities: aiCapabilities,
});
