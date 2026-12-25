import type { AgentProviderId } from '@lumacast/agent-model';
import { AnthropicAdapter } from './anthropic-adapter';
import { OpenAiCompatibleAdapter } from './openai-compatible-adapter';
import { OpenCodeZenAdapter } from './opencode-zen-adapter';
import type { ProviderAdapter, ProviderAdapterOptions } from './types';

export type {
  AssistantPart,
  ProviderChatRequest,
  ProviderErrorCode,
  ProviderMessage,
  ProviderPicture,
  ProviderStreamEvent,
  ProviderToolDefinition,
  ProviderToolResult,
} from './types';

/**
 * Builds the `ProviderAdapter` for one `AgentProviderId`. OpenCode Zen owns
 * mixed-protocol routing; the remaining non-Anthropic providers use the
 * OpenAI Chat Completions wire format.
 */
export function createProviderAdapter(provider: AgentProviderId, options: ProviderAdapterOptions): ProviderAdapter {
  if (provider === 'anthropic') {
    return new AnthropicAdapter(options);
  }
  if (provider === 'opencode') {
    return new OpenCodeZenAdapter(options);
  }
  return new OpenAiCompatibleAdapter(provider, options);
}
