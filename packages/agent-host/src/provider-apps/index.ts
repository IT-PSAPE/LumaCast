import { CodexApp } from './codex-app';
import type { ProviderApp } from './types';

export type { ProviderApp, ProviderAppChatRequest } from './types';

/** Every provider app the assistant can use. Supporting another is one more entry. */
export function createProviderApps(appName: string): ProviderApp[] {
  return [new CodexApp({ appName })];
}
