// Resolves the renderer's one privileged surface: `window.lumachord` inside
// Electron. The in-memory mock exists only for development (the browser
// preview) and tests; a production build never falls back to it, so a missing
// bridge fails loudly instead of running an editor that silently discards
// every save. `import.meta.env.DEV` is a build-time constant, so the guarded
// branch, and with it the mock module, is dropped from production bundles.
import { createMockApi } from './mock-api';
import type { ChordDesktopAPI } from '../shared/desktop-api';

export const MISSING_BRIDGE_MESSAGE = 'The LumaChord desktop bridge is unavailable. Restart LumaChord; if this persists, reinstall it.';

let mockApi: ChordDesktopAPI | null = null;

export function getApi(): ChordDesktopAPI {
  if (typeof window !== 'undefined' && window.lumachord) return window.lumachord;
  if (!import.meta.env.DEV) throw new Error(MISSING_BRIDGE_MESSAGE);
  if (!mockApi) mockApi = createMockApi();
  return mockApi;
}
