import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

// Loading either SDK takes longer than opening the window, so they wait until the assistant is used. Node keeps what it
// loaded, so asking again is a lookup.
export const loadAnthropic = () => (require('@anthropic-ai/sdk') as typeof import('@anthropic-ai/sdk')).Anthropic;
export const loadOpenAI = () => (require('openai') as typeof import('openai')).OpenAI;
