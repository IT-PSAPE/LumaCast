import type { AgentModelInfo, AgentProviderId } from '@lumacast/agent-model';

/**
 * Models that take no pictures, at providers whose catalog doesn't say so.
 * Only ones that are certain: a model that is missing here is offered, and
 * says no to its first picture. A server of one's own is never judged by name.
 */
const TEXT_ONLY: Partial<Record<AgentProviderId, RegExp>> = {
  openai: /^(gpt-3\.5|gpt-4(-32k)?(-\d{4})?$|gpt-4(-\d{4}|-turbo)?-preview|o1-(mini|preview)|o3-mini|gpt-oss)/,
  groq: /gpt-oss|llama-?3[.-](?!2-(11|90)b)|llama3-|llama-guard-3|mixtral|gemma2|deepseek-r1|qwen-?(qwq|2\.5|3-32b|qwen3-32b)|qwen\/qwen3-32b|kimi-k2-instruct|allam/,
};

/** `null` when nobody knows. What a provider says about its own model comes first. */
export function seesPictures(provider: AgentProviderId, model: Pick<AgentModelInfo, 'id' | 'supportsPictures'>): boolean | null {
  return model.supportsPictures ?? (TEXT_ONLY[provider]?.test(model.id) ? false : null);
}

export function withPictureKnowledge(provider: AgentProviderId, models: readonly AgentModelInfo[]): AgentModelInfo[] {
  return models.map((model) => {
    const sees = seesPictures(provider, model);
    return sees === null ? model : { ...model, supportsPictures: sees };
  });
}
