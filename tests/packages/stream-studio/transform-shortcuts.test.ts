// @vitest-environment jsdom
import { fireEvent, renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { useHotkeys, type UseHotkeysParams } from '../../../packages/stream-studio/src/features/hotkeys/use-hotkeys';

it('stretches a source with Cmd/Ctrl+S and leaves the separator chord alone', () => {
  const selectedSource = { id: 'source', kind: 'image', visible: true };
  const stretchSource = vi.fn();
  const { unmount } = renderHook(() => useHotkeys({
    selectedSource, stretchSource,
    project: { activeSceneId: 'active', scenes: [{ id: 'active', sources: [selectedSource] }] },
    api: { onGlobalHotkey: () => () => {} },
  } as unknown as UseHotkeysParams));
  try {
    for (const modifier of [{ ctrlKey: true }, { metaKey: true }]) {
      const key = { key: 's', code: 'KeyS', ...modifier };
      expect(fireEvent.keyDown(window, { ...key, shiftKey: true })).toBe(true);
      expect(fireEvent.keyDown(window, { ...key, altKey: true })).toBe(true);
      expect(fireEvent.keyDown(window, key)).toBe(false);
    }
    expect(stretchSource).toHaveBeenCalledTimes(2);
  } finally { unmount(); }
});
