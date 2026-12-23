import Anthropic from '@anthropic-ai/sdk';
import type { LlmClient, LlmMessage, LlmRequest } from './types.ts';

/**
 * Real client. The SDK already retries 408/409/429/5xx with exponential backoff (honouring
 * retry-after); we raise maxRetries for long runs. Requests go through the beta endpoint because the
 * executor uses server-side context editing and refusal fallbacks.
 */
export class AnthropicLlmClient implements LlmClient {
  private client: Anthropic;
  constructor(opts: { apiKey?: string; maxRetries?: number } = {}) {
    this.client = new Anthropic({
      ...(opts.apiKey ? { apiKey: opts.apiKey } : {}),
      maxRetries: opts.maxRetries ?? 5,
      timeout: 10 * 60_000,
    });
  }
  async create(req: LlmRequest, opts: { signal?: AbortSignal } = {}): Promise<LlmMessage> {
    return this.client.beta.messages.create(req, opts.signal ? { signal: opts.signal } : {});
  }
}
