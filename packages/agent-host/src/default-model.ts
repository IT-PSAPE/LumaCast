import type { AgentModelInfo, AgentProviderId } from '@lumacast/agent-model';

/**
 * Model families worth starting with, best first: ones that use tools well and
 * see pictures, without being a provider's most expensive. Families rather than ids, so the
 * newest release of each wins without an update to the app.
 */
const PREFERRED: Readonly<Record<AgentProviderId, readonly RegExp[]>> = {
  anthropic: [/^claude-sonnet-\d/],
  openai: [/^gpt-\d+(\.\d+)?$/],
  google: [/^(models\/)?gemini-\d+(\.\d+)?-flash$/],
  groq: [/llama-4-maverick/, /llama-4/],
  openrouter: [/^anthropic\/claude-sonnet-\d+(\.\d+)?$/],
  opencode: [/^claude-sonnet-\d/],
  'openai-compatible': [],
};

const NOT_FOR_CHAT = /embed|whisper|tts|audio|speech|transcri|realtime|image|imagen|veo|dall-e|sora|moderation|guard|davinci|babbage/i;

/** Compares release numbers without letting a date stamp outrank a version. */
function versionOf(id: string): string {
  return id.replace(/-\d{8}$/, '').replace(/-\d{4}-\d{2}-\d{2}$/, '');
}

/** The model to start a new connection with, or `null` when the provider listed none that can chat. */
export function defaultModel(provider: AgentProviderId, models: readonly AgentModelInfo[]): string | null {
  const usable = models.filter((model) => model.supportsTools && model.supportsPictures !== false && !NOT_FOR_CHAT.test(model.id));
  for (const family of PREFERRED[provider]) {
    const newest = usable
      .filter((model) => family.test(model.id))
      .sort((a, b) => versionOf(b.id).localeCompare(versionOf(a.id), 'en', { numeric: true }))[0];
    if (newest) return newest.id;
  }
  return usable[0]?.id ?? null;
}
