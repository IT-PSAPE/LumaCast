import { describe, expect, it } from 'vitest';
import type { AgentModelInfo } from '@lumacast/agent-model';
import { lookingRules } from '../../../packages/agent-host/src/looking';
import { seesPictures, withPictureKnowledge } from '../../../packages/agent-host/src/text-only-models';

describe('how to check work', () => {
  it('names the tools an app has for looking', () => {
    const rules = lookingRules([{ name: 'grid', looks: true }, { name: 'rename' }, { name: 'one', looks: true }]);
    expect(rules).toContain('These tools show you pictures: grid, one.');
    expect(rules).not.toContain('rename');
  });

  it('says nothing in an app without such tools', () => {
    expect(lookingRules([{ name: 'rename' }])).toBe('');
  });
});

describe('models that cannot see', () => {
  const model = (id: string, supportsPictures?: boolean) => ({ id, supportsPictures });

  it.each([
    ['openai', 'gpt-3.5-turbo'], ['openai', 'gpt-4'], ['openai', 'gpt-4-0613'], ['openai', 'o1-mini'], ['openai', 'o3-mini'],
    ['groq', 'openai/gpt-oss-120b'], ['groq', 'llama-3.3-70b-versatile'], ['groq', 'llama3-8b-8192'],
  ] as const)('knows %s %s is one', (provider, id) => {
    expect(seesPictures(provider, model(id))).toBe(false);
  });

  it.each([
    ['openai', 'gpt-4o'], ['openai', 'gpt-4-turbo'], ['openai', 'gpt-4.1'], ['openai', 'gpt-6'], ['openai', 'o3'],
    ['groq', 'llama-3.2-11b-vision-preview'], ['groq', 'meta-llama/llama-4-maverick-17b-128e-instruct'],
    ['openai-compatible', 'gpt-3.5-turbo'], ['openrouter', 'openai/gpt-3.5-turbo'],
  ] as const)('does not judge %s %s', (provider, id) => {
    expect(seesPictures(provider, model(id))).toBeNull();
  });

  it('believes the provider about its own model first', () => {
    expect(seesPictures('openai', model('gpt-4', true))).toBe(true);
    expect(seesPictures('openrouter', model('any', false))).toBe(false);
    const known = [{ id: 'gpt-4' }, { id: 'gpt-6' }] as AgentModelInfo[];
    expect(withPictureKnowledge('openai', known)).toEqual([{ id: 'gpt-4', supportsPictures: false }, { id: 'gpt-6' }]);
  });
});
