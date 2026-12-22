import type { LlmProvider } from '@michrazon/core';
import type { z } from 'zod';

/** A call failed after tokens were spent: the budget still has to count them. */
export class ChatError extends Error {
  constructor(
    message: string,
    readonly tokens: number,
  ) {
    super(message);
    this.name = 'ChatError';
  }
}

/** Upper-side estimate (Hebrew runs about 2 characters per token). */
export const estimateTokens = (prompt: string, maxOutputTokens: number): number =>
  Math.ceil(prompt.length / 2) + maxOutputTokens;

/** One structured-output call, validated with zod. No retry: callers fall back to local logic. */
export async function completeJson<T>(
  provider: LlmProvider,
  req: {
    what: string;
    system: string;
    user: string;
    jsonSchema: object;
    schema: z.ZodType<T>;
    maxOutputTokens: number;
    timeoutMs: number;
  },
): Promise<{ value: T; tokens: number }> {
  const res = await provider.complete({
    system: req.system,
    user: req.user,
    jsonSchema: req.jsonSchema,
    maxOutputTokens: req.maxOutputTokens,
    temperature: 0,
    timeoutMs: req.timeoutMs,
  });
  const tokens = res.inputTokens + res.outputTokens;
  try {
    return { value: req.schema.parse(JSON.parse(res.text)), tokens };
  } catch {
    throw new ChatError(`${req.what} returned an invalid response`, tokens);
  }
}
