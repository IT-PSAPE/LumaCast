import { CodexApp } from './codex-app';
import type { ProviderApp } from './types';

export type { ProviderApp, ProviderAppChatRequest } from './types';

/** Every provider app LumaCast can use. Supporting another is one more entry. */
export function createProviderApps(): ProviderApp[] {
  return [new CodexApp()];
}
