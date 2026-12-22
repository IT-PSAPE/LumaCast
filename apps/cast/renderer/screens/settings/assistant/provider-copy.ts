import type { AgentProviderId } from '@lumacast/protocol';

export interface ProviderCopy {
  id: AgentProviderId;
  name: string;
  /** Who accepts or refuses the key, as the start of a sentence and inside one. */
  subject: string;
  object: string;
  keyPlaceholder: string;
  /** Where a person gets a key. The page's origin must be in `APPROVED_EXTERNAL_ORIGINS` (`apps/cast/main/security.ts`). */
  keyPage: { source: string; url: string } | null;
  description?: string;
}

/** In the order Settings lists them. */
export const PROVIDER_COPY: readonly ProviderCopy[] = [
  {
    id: 'anthropic', name: 'Anthropic', subject: 'Anthropic', object: 'Anthropic', keyPlaceholder: 'Paste your Anthropic key',
    keyPage: { source: 'Anthropic', url: 'https://platform.claude.com/settings/keys' },
  },
  {
    id: 'openai', name: 'OpenAI', subject: 'OpenAI', object: 'OpenAI', keyPlaceholder: 'Paste your OpenAI key',
    keyPage: { source: 'OpenAI', url: 'https://platform.openai.com/api-keys' },
  },
  {
    id: 'google', name: 'Google Gemini', subject: 'Google', object: 'Google', keyPlaceholder: 'Paste your Google AI key',
    keyPage: { source: 'Google AI Studio', url: 'https://aistudio.google.com/api-keys' },
  },
  {
    id: 'opencode', name: 'OpenCode Zen', subject: 'OpenCode', object: 'OpenCode', keyPlaceholder: 'Paste your OpenCode Zen key',
    keyPage: { source: 'OpenCode', url: 'https://opencode.ai/console' },
  },
  {
    id: 'groq', name: 'Groq', subject: 'Groq', object: 'Groq', keyPlaceholder: 'Paste your Groq key',
    keyPage: { source: 'Groq', url: 'https://console.groq.com/keys' },
  },
  {
    id: 'openrouter', name: 'OpenRouter', subject: 'OpenRouter', object: 'OpenRouter', keyPlaceholder: 'Paste your OpenRouter key',
    keyPage: { source: 'OpenRouter', url: 'https://openrouter.ai/settings/keys' },
  },
  {
    id: 'openai-compatible', name: 'Other', subject: 'Your server', object: 'your server', keyPlaceholder: 'Key, if your server needs one',
    keyPage: null, description: 'Any server that works like the OpenAI API, such as LM Studio or Ollama.',
  },
];

/** The plan a provider's app runs on. */
export const PLAN_NAMES: Partial<Record<AgentProviderId, string>> = { openai: 'ChatGPT' };
