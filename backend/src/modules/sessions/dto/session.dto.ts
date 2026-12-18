import { z } from 'zod';

export const createSessionSchema = z.object({
  title: z.string().max(500).nullish(),
  agentId: z.string().uuid().nullish(),
});

export type CreateSessionDto = z.infer<typeof createSessionSchema> & {
  // Injected by the controller from the authenticated JWT, never the client.
  userId?: string;
};

export const sendMessageSchema = z.object({
  content: z.string().trim().min(1, 'Message content must not be empty').max(20000),
});

export type SendMessageDto = z.infer<typeof sendMessageSchema>;
