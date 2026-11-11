import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, renderHook } from '@testing-library/react';

const fakes = vi.hoisted(() => ({
  order: [] as string[],
  clearAudio: vi.fn(),
  clearAllLayers: vi.fn(),
  dispatch: vi.fn(),
}));

vi.mock('../../../../../apps/cast/renderer/contexts/playback/playback-context', () => ({
  useAudio: () => ({ clearAudio: () => { fakes.order.push('audio'); fakes.clearAudio(); } }),
  usePresentationLayers: () => ({ clearAllLayers: () => { fakes.order.push('layers'); fakes.clearAllLayers(); } }),
}));
vi.mock('../../../../../apps/cast/renderer/utils/automation-events', () => ({
  dispatchAutomationTriggerEvent: (event: unknown) => { fakes.order.push('sweep'); fakes.dispatch(event); },
}));

import { useClearAllOutput } from '../../../../../apps/cast/renderer/hooks/use-clear-all-output';

afterEach(() => {
  cleanup();
  fakes.order.length = 0;
  vi.clearAllMocks();
});

describe('useClearAllOutput', () => {
  it('stops audio, clears every layer, then signals no slide is live', () => {
    const { result } = renderHook(() => useClearAllOutput());
    result.current();
    expect(fakes.order).toEqual(['audio', 'layers', 'sweep']);
    expect(fakes.dispatch).toHaveBeenCalledWith({ triggerType: 'slide.activate', sourceId: null });
  });
});
