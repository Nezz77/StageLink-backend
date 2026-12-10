import { z } from 'zod';

export const briefDetails = {
  eventType: z.string().trim().min(1).max(80).nullable().optional(),
  eventTime: z.string().length(5).regex(/^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/)
    .describe('Local event time in Asia/Colombo, in 24-hour HH:mm format.')
    .nullable().optional(),
};
