import type { AgentProviderId } from '@lumacast/agent-model';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createProviderAdapter, type ProviderErrorCode } from '../../../packages/agent-host/src/providers';

afterEach(() => vi.unstubAllGlobals());

const KEYED: AgentProviderId[] = ['anthropic', 'openai', 'google', 'groq', 'openrouter', 'opencode', 'openai-compatible'];

function answer(status: number, error: unknown) {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error }), {
    status, headers: { 'content-type': 'application/json', 'x-should-retry': 'false' },
  })));
}

async function chatError(provider: AgentProviderId, model = 'test-model'): Promise<{ code: ProviderErrorCode } | undefined> {
  const adapter = createProviderAdapter(provider, { apiKey: 'test-key', appName: 'LumaCast', baseUrl: provider === 'openai-compatible' ? 'http://localhost:1/v1' : null });
  for await (const event of adapter.chat({ model, system: '', messages: [{ role: 'user', content: 'Hi' }], tools: [], maxOutputTokens: null, signal: new AbortController().signal })) {
    if (event.type === 'error') return { code: event.code };
  }
  return undefined;
}

describe('what a failed request is blamed on', () => {
  it.each(KEYED)('is the key when %s answers 401', async (provider) => {
    answer(401, { type: 'authentication_error', message: 'Bad key' });
    expect(await chatError(provider)).toEqual({ code: 'auth' });
  });

  it.each(KEYED)('is the network when %s cannot be reached', async (provider) => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('refused'), { code: 'ECONNREFUSED' }) }); }));
    expect(await chatError(provider)).toEqual({ code: 'network' });
  }, 15_000);

  it.each<[string, AgentProviderId, number, unknown, ProviderErrorCode]>([
    ['Google’s 400 for a bad key', 'google', 400, { code: 400, status: 'INVALID_ARGUMENT', message: 'API key not valid. Please pass a valid API key.', details: [{ reason: 'API_KEY_INVALID' }] }, 'auth'],
    ['a key without access', 'openai', 403, { message: 'No access' }, 'auth'],
    ['an unknown model as a 404', 'anthropic', 404, { type: 'not_found_error', message: 'model: gone' }, 'invalid_model'],
    ['an unknown model as a 400', 'groq', 400, { message: 'gone', code: 'model_not_found' }, 'invalid_model'],
    ['an unknown OpenRouter model', 'openrouter', 400, { code: 400, message: 'gone is not a valid model ID' }, 'invalid_model'],
    ['an empty OpenRouter balance', 'openrouter', 402, { code: 402, message: 'Insufficient credits' }, 'rate_limit'],
    ['an OpenRouter spending limit', 'openrouter', 403, { code: 403, message: 'Key limit exceeded' }, 'rate_limit'],
    ['an empty Zen balance as a 401', 'opencode', 401, { type: 'CreditsError', message: 'Insufficient balance' }, 'rate_limit'],
    ['too many requests', 'openai', 429, { message: 'Slow down' }, 'rate_limit'],
    ['a malformed request', 'openai', 400, { message: 'Invalid input' }, 'provider'],
  ])('reads %s correctly', async (_name, provider, status, error, code) => {
    answer(status, error);
    expect(await chatError(provider)).toEqual({ code });
  }, 15_000);
});
