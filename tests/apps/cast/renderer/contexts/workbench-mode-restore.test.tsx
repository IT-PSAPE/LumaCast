import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import { WorkbenchProvider, useWorkbench } from '../../../../../apps/cast/renderer/contexts/workbench-context';

// Opening Stream starts the stream runtime (cameras, microphones). It must never happen by itself at launch, so a
// stored `stream` mode opens as Show.

const MODE_KEY = 'lumacast.workbench-mode.v1';

beforeEach(() => window.localStorage.clear());
afterEach(cleanup);

function mount() {
  return renderHook(() => useWorkbench(), { wrapper: WorkbenchProvider });
}

describe('WorkbenchProvider — launch mode', () => {
  it('opens as Show when the stored mode is stream', () => {
    window.localStorage.setItem(MODE_KEY, 'stream');
    expect(mount().result.current.state.workbenchMode).toBe('show');
  });

  it('still restores every other stored mode', () => {
    for (const mode of ['show', 'item-editor', 'overlay-editor', 'theme-editor', 'stage-editor', 'automation-editor', 'settings']) {
      window.localStorage.setItem(MODE_KEY, mode);
      expect(mount().result.current.state.workbenchMode).toBe(mode);
      cleanup();
    }
  });

  it('accepts stream as a mode to enter', () => {
    const view = mount();
    act(() => view.result.current.actions.setWorkbenchMode('stream'));
    expect(view.result.current.state.workbenchMode).toBe('stream');
  });
});
