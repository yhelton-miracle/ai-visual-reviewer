import type Anthropic from '@anthropic-ai/sdk';

export type LlmRequest = Anthropic.Beta.Messages.MessageCreateParamsNonStreaming;
export type LlmMessage = Anthropic.Beta.Messages.BetaMessage;
export type LlmMessageParam = Anthropic.Beta.Messages.BetaMessageParam;
export type LlmTool = Anthropic.Beta.Messages.BetaTool;
export type LlmContentBlock = Anthropic.Beta.Messages.BetaContentBlock;
export type LlmToolResult = Anthropic.Beta.Messages.BetaToolResultBlockParam;

/** §5.7 — the only seam between the agent and the model, so tests can replay scripted responses. */
export interface LlmClient {
  create(req: LlmRequest, opts?: { signal?: AbortSignal }): Promise<LlmMessage>;
}

/** Cost of one response in USD, including cache reads/writes (prices per MTok from @air/shared). */
export function usageCost(
  usage: LlmMessage['usage'],
  price: { input: number; output: number },
): { tokensIn: number; tokensOut: number; cost: number } {
  const cacheWrite = usage.cache_creation_input_tokens ?? 0;
  const cacheRead = usage.cache_read_input_tokens ?? 0;
  const tokensIn = usage.input_tokens + cacheWrite + cacheRead;
  const cost =
    (usage.input_tokens * price.input +
      cacheWrite * price.input * 1.25 +
      cacheRead * price.input * 0.05 +
      usage.output_tokens * price.output) /
    1_000_000;
  return { tokensIn, tokensOut: usage.output_tokens, cost };
}
