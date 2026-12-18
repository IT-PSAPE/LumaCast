import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { createNavigationPolicy, createRendererRecovery, isTrustedRendererUrl, resolveDevServerOrigin } from '@lumacast/desktop';

vi.mock('electron', () => ({ app: {}, BrowserWindow: {}, dialog: {}, nativeTheme: {}, shell: {} }));

it('blanks before recovery, prompts on a crash loop, and allows a fresh retry', async () => {
  const actions: string[] = [];
  const recovery = createRendererRecovery({
    now: () => 100, beforeRecovery: () => { actions.push('blank'); throw new Error('offline'); },
    reload: () => { actions.push('reload'); }, prompt: async () => { actions.push('prompt'); return 'reload'; },
    forceCrash: vi.fn(), quit: vi.fn(), isShuttingDown: () => false, isWindowDestroyed: () => false,
    log: vi.fn(), setTimer: vi.fn(), clearTimer: vi.fn(),
  });
  expect(await recovery.onProcessGone({ reason: 'crashed' })).toBe('reload');
  expect(await recovery.onProcessGone({ reason: 'crashed' })).toBe('prompt');
  expect(await recovery.onProcessGone({ reason: 'crashed' })).toBe('reload');
  expect(await recovery.onProcessGone({ reason: 'clean-exit' })).toBe('ignore');
  expect(actions).toEqual(['blank', 'reload', 'blank', 'prompt', 'reload', 'blank', 'reload']);
  recovery.dispose();
});

it('trusts only the packaged file and exact development and external origins', () => {
  const file = path.resolve('renderer/index.html');
  const devServerOrigin = resolveDevServerOrigin('http://localhost:5173/app');
  const options = { packagedRendererFile: file, devServerOrigin };
  expect(isTrustedRendererUrl(pathToFileURL(file).href, options)).toBe(true);
  expect(isTrustedRendererUrl(pathToFileURL(path.resolve('other/index.html')).href, options)).toBe(false);
  expect(isTrustedRendererUrl('http://localhost:5174', options)).toBe(false);
  expect(resolveDevServerOrigin('http://localhost.example:5173')).toBeNull();
  const policy = createNavigationPolicy({ approvedExternalOrigins: ['https://example.com'] });
  expect(policy.isApprovedExternalUrl('https://example.com/help')).toBe(true);
  expect(policy.isApprovedExternalUrl('https://example.com.evil.test')).toBe(false);
  expect(policy.isApprovedExternalUrl('https://user@example.com')).toBe(false);
});
