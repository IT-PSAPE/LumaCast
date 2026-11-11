import type { WebPreferences } from 'electron';
import { createSecureWebPreferences } from '@lumacast/desktop';

// The shared trust boundary (sandbox, context isolation, no Node integration)
// plus Cast's two deliberate deviations: the workbench keeps painting when
// hidden so NDI frames never stall, and the NDI GPU window is offscreen.
export function createWorkbenchWebPreferences(preloadPath: string): WebPreferences {
  return { ...createSecureWebPreferences(preloadPath), backgroundThrottling: false };
}

export function createNdiGpuWebPreferences(preloadPath: string): WebPreferences {
  return {
    ...createSecureWebPreferences(preloadPath),
    offscreen: { useSharedTexture: true },
    backgroundThrottling: false,
    autoplayPolicy: 'no-user-gesture-required',
  };
}
