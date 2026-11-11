import { describe, expect, it } from 'vitest';
import { createSecureWebPreferences } from '@lumacast/desktop';
import { createNdiGpuWebPreferences, createWorkbenchWebPreferences } from '../../../../apps/cast/main/web-preferences';

describe('Cast window web preferences', () => {
  it('workbench window: shared secure trust boundary plus unthrottled background painting', () => {
    expect(createWorkbenchWebPreferences('/p/preload.js')).toEqual({
      ...createSecureWebPreferences('/p/preload.js'),
      backgroundThrottling: false,
    });
  });

  it('workbench window: keeps the sandbox on and Node out of the renderer', () => {
    const prefs = createWorkbenchWebPreferences('/p/preload.js');
    expect(prefs).toMatchObject({
      preload: '/p/preload.js',
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      nodeIntegrationInWorker: false,
      nodeIntegrationInSubFrames: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
    });
  });

  it('NDI GPU window: same boundary, offscreen shared-texture rendering, autoplay allowed', () => {
    const prefs = createNdiGpuWebPreferences('/p/gpu.js');
    expect(prefs).toEqual({
      ...createSecureWebPreferences('/p/gpu.js'),
      offscreen: { useSharedTexture: true },
      backgroundThrottling: false,
      autoplayPolicy: 'no-user-gesture-required',
    });
    expect(prefs.sandbox).toBe(true);
    expect(prefs.nodeIntegration).toBe(false);
  });
});
