// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MediaAsset } from '@lumacast/composition';
import { createBinSortHook, compareByKey } from '../../../apps/cast/renderer/hooks/use-bin-sort';
import { useClearAllOutput } from '../../../apps/cast/renderer/hooks/use-clear-all-output';
import { useGridSize } from '../../../apps/cast/renderer/hooks/use-grid-size';
import { useIndexedSelection } from '../../../apps/cast/renderer/hooks/use-indexed-selection';
import { useLatest } from '../../../apps/cast/renderer/hooks/use-latest';
import { useLocalStorage } from '../../../apps/cast/renderer/hooks/use-local-storage';
import { useMediaProxyMap } from '../../../apps/cast/renderer/hooks/use-media-proxy-map';
import { useSlideRangeSelection } from '../../../apps/cast/renderer/hooks/use-slide-range-selection';
import { useSlideSelectionKeyboard } from '../../../apps/cast/renderer/hooks/use-slide-selection-keyboard';
import { useStagedCollection } from '../../../apps/cast/renderer/hooks/use-staged-collection';
import { useSystemFonts } from '../../../apps/cast/renderer/hooks/use-system-fonts';
import { AUTOMATION_TRIGGER_EVENT } from '../../../apps/cast/renderer/utils/automation-events';
import type { WorkbenchMode } from '../../../apps/cast/renderer/types/ui';

const fixture = vi.hoisted(() => ({
  clearAudio: vi.fn(),
  clearAllLayers: vi.fn(),
  mediaAssets: [] as MediaAsset[],
}));
vi.mock('../../../apps/cast/renderer/contexts/playback/playback-context', () => ({
  useAudio: () => ({ clearAudio: fixture.clearAudio }),
  usePresentationLayers: () => ({ clearAllLayers: fixture.clearAllLayers }),
}));
vi.mock('../../../apps/cast/renderer/contexts/use-project-content', () => ({
  useProjectContent: () => ({ mediaAssets: fixture.mediaAssets }),
}));

const originalFontQuery = Object.getOwnPropertyDescriptor(window, 'queryLocalFonts');
function fontQuery(value: unknown) {
  Object.defineProperty(window, 'queryLocalFonts', { configurable: true, writable: true, value });
}
function media(id: string, thumbnailSrc?: string): MediaAsset {
  return { id, name: id, src: `media:${id}`, type: 'image', width: null, height: null, duration: null,
    codec: null, order: 0, createdAt: '1', updatedAt: '1', thumbnailSrc };
}
beforeEach(() => { localStorage.clear(); vi.clearAllMocks(); fixture.mediaAssets = []; });
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  localStorage.clear();
  if (originalFontQuery) Object.defineProperty(window, 'queryLocalFonts', originalFontQuery);
  else Reflect.deleteProperty(window, 'queryLocalFonts');
});

describe('renderer preferences and state hooks', () => {
  it('synchronizes bin sort subscribers and keeps state when storage fails', () => {
    localStorage.setItem('test-sort', '{"key":"name","direction":"asc"}');
    const useSort = createBinSortHook({ storageKey: 'test-sort', defaultSort: { key: 'modified', direction: 'desc' }, validKeys: ['name', 'modified'] });
    const first = renderHook(useSort);
    const second = renderHook(useSort);
    expect(first.result.current.sort).toEqual({ key: 'name', direction: 'asc' });
    act(() => first.result.current.setSort({ key: 'modified', direction: 'asc' }));
    expect(second.result.current.sort).toEqual({ key: 'modified', direction: 'asc' });
    expect(JSON.parse(localStorage.getItem('test-sort')!)).toEqual(second.result.current.sort);
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('storage full'); });
    act(() => second.result.current.setSort({ key: 'name', direction: 'desc' }));
    expect(first.result.current.sort).toEqual({ key: 'name', direction: 'desc' });
    first.unmount();
    second.unmount();
    const a = { name: 'B', createdAt: '2', updatedAt: '1' };
    const b = { name: 'A', createdAt: '1', updatedAt: '2' };
    expect(compareByKey(a, b, 'name', (x) => x.name)).toBeGreaterThan(0);
    expect(compareByKey(a, b, 'created', (x) => x.name)).toBeGreaterThan(0);
    expect(compareByKey(a, b, 'modified', (x) => x.name)).toBeLessThan(0);
  });

  it('falls back from invalid saved sort settings', () => {
    for (const [key, value] of [['invalid-json', '{'], ['invalid-key', '{"key":"missing","direction":"asc"}'], ['invalid-direction', '{"key":"name","direction":"sideways"}']]) {
      localStorage.setItem(key, value);
      const useSort = createBinSortHook({ storageKey: key, defaultSort: { key: 'name', direction: 'desc' }, validKeys: ['name'] });
      const hook = renderHook(useSort);
      expect(hook.result.current.sort).toEqual({ key: 'name', direction: 'desc' });
      hook.unmount();
    }
  });

  it('clamps grid sizes on read and write and persists a valid selection', () => {
    localStorage.setItem('grid', '900');
    const hook = renderHook(() => useGridSize('grid', 4, 2, 8, 2));
    expect(hook.result.current).toMatchObject({ gridSize: 8, min: 2, max: 8, step: 2 });
    act(() => hook.result.current.setGridSize(-1));
    expect(hook.result.current.gridSize).toBe(2);
    expect(localStorage.getItem('grid')).toBe('2');
    localStorage.setItem('bad-grid', 'garbage');
    expect(renderHook(() => useGridSize('bad-grid', 4, 2, 8)).result.current.gridSize).toBe(4);
    localStorage.setItem('custom', 'yes');
    const custom = renderHook(() => useLocalStorage('custom', false, (raw) => raw === 'yes', (v) => v ? 'yes' : 'no'));
    expect(custom.result.current[0]).toBe(true);
    act(() => custom.result.current[1](false));
    expect(localStorage.getItem('custom')).toBe('no');
    localStorage.setItem('null-parse', 'invalid');
    expect(renderHook(() => useLocalStorage('null-parse', 7, () => null)).result.current[0]).toBe(7);
  });

  it('keeps per-item indices and exposes the latest committed value to listeners', () => {
    const hook = renderHook(({ value }) => ({ selection: useIndexedSelection(), latest: useLatest(value) }), { initialProps: { value: 'a' } });
    const ref = hook.result.current.latest;
    act(() => { hook.result.current.selection.update('one', 2); hook.result.current.selection.update('two', 4); });
    hook.rerender({ value: 'b' });
    expect(hook.result.current.selection.indices).toEqual({ one: 2, two: 4 });
    expect(hook.result.current.latest).toBe(ref);
    expect(ref.current).toBe('b');
  });

  it('keeps the proxy map through unrelated asset changes and replaces it with a changed thumbnail', () => {
    fixture.mediaAssets = [media('a'), media('b', 'thumb:b')];
    const hook = renderHook(useMediaProxyMap);
    expect([...hook.result.current]).toEqual([['media:b', 'thumb:b']]);
    const before = hook.result.current;
    fixture.mediaAssets = [{ ...media('a'), name: 'Renamed' }, media('b', 'thumb:b')];
    hook.rerender();
    expect(hook.result.current).toBe(before);
    fixture.mediaAssets = [media('a', 'thumb:a'), media('b', 'thumb:b')];
    hook.rerender();
    expect([...hook.result.current]).toEqual([['media:a', 'thumb:a'], ['media:b', 'thumb:b']]);
  });

  it('clears audio and layers and announces that no slide is live', () => {
    const listener = vi.fn();
    window.addEventListener(AUTOMATION_TRIGGER_EVENT, listener);
    const hook = renderHook(useClearAllOutput);
    act(() => hook.result.current());
    expect(fixture.clearAudio).toHaveBeenCalledOnce();
    expect(fixture.clearAllLayers).toHaveBeenCalledOnce();
    expect(listener.mock.calls[0][0].detail).toEqual({ triggerType: 'slide.activate', sourceId: null });
    window.removeEventListener(AUTOMATION_TRIGGER_EVENT, listener);
  });
});

describe('slide selection and staged edits', () => {
  it('repairs a removed anchor and follows the active slide when only one is selected', () => {
    const hook = renderHook(({ active, ordered }) => useSlideRangeSelection(ordered, active, 'scope'), {
      initialProps: { active: 0, ordered: ['a', 'b', 'c', 'd'] },
    });
    act(() => hook.result.current.selectSlide(2, false));
    expect([...hook.result.current.selectedSlideIds]).toEqual(['c']);
    hook.rerender({ active: 0, ordered: ['a', 'b', 'd'] });
    expect([...hook.result.current.selectedSlideIds]).toEqual([]);
    act(() => hook.result.current.selectSlide(2, true));
    expect([...hook.result.current.selectedSlideIds]).toEqual(['a', 'b', 'd']);
    act(() => hook.result.current.selectSlide(1, false));
    hook.rerender({ active: 2, ordered: ['a', 'b', 'd'] });
    expect([...hook.result.current.selectedSlideIds]).toEqual(['d']);
    hook.rerender({ active: -1, ordered: [] });
    expect([...hook.result.current.selectedSlideIds]).toEqual([]);
  });

  it('selects ranges and toggles, retains groups through focus changes, and resets across scopes', () => {
    const ids = ['a', 'b', 'c', 'd'];
    const hook = renderHook(({ active, scope, ordered }) => useSlideRangeSelection(ordered, active, scope), {
      initialProps: { active: 0, scope: 'one', ordered: ids },
    });
    act(() => hook.result.current.selectSlide(2, true));
    expect([...hook.result.current.selectedSlideIds]).toEqual(['a', 'b', 'c']);
    expect(hook.result.current.actionSlideIds('b')).toEqual(['a', 'b', 'c']);
    expect(hook.result.current.actionSlideIds('d')).toEqual(['d']);
    act(() => hook.result.current.selectSlide(1, false, true));
    expect([...hook.result.current.selectedSlideIds]).toEqual(['a', 'c']);
    hook.rerender({ active: 2, scope: 'one', ordered: ids });
    expect([...hook.result.current.selectedSlideIds]).toEqual(['a', 'c']);
    hook.rerender({ active: 0, scope: 'one', ordered: ['a', 'd'] });
    expect([...hook.result.current.selectedSlideIds]).toEqual(['a']);
    act(() => hook.result.current.selectAll(['d', 'unknown']));
    expect([...hook.result.current.selectedSlideIds]).toEqual(['d']);
    act(() => hook.result.current.selectSlide(99, false));
    expect([...hook.result.current.selectedSlideIds]).toEqual(['d']);
    hook.rerender({ active: 0, scope: 'two', ordered: ['x', 'y'] });
    expect([...hook.result.current.selectedSlideIds]).toEqual(['x']);
    act(() => hook.result.current.clearSelection());
    expect([...hook.result.current.selectedSlideIds]).toEqual([]);
    hook.rerender({ active: -1, scope: 'three', ordered: [] });
    expect([...hook.result.current.selectedSlideIds]).toEqual([]);
  });

  it('only auto-pushes pending staged changes when leaving the editor', () => {
    const persisted = [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }];
    const signatureOf = (item: typeof persisted[number]) => item.name;
    const push = vi.fn();
    const hook = renderHook(({ mode }: { mode: WorkbenchMode }) => useStagedCollection({
      persistedItems: persisted, signatureOf, workbenchModeKey: 'theme-editor', currentWorkbenchMode: mode,
    }), { initialProps: { mode: 'theme-editor' } });
    expect(hook.result.current.currentItemId).toBe('a');
    act(() => {
      hook.result.current.registerAutoPush(push);
      hook.result.current.setCurrentItemId('b');
      hook.result.current.setStagedItems([{ id: 'a', name: 'Edited' }, persisted[1]]);
    });
    expect(hook.result.current.hasPendingChanges).toBe(true);
    hook.rerender({ mode: 'show' });
    expect(push).toHaveBeenCalledOnce();
    hook.rerender({ mode: 'stream' });
    expect(push).toHaveBeenCalledOnce();
    hook.rerender({ mode: 'theme-editor' });
    act(() => hook.result.current.setIsPushingChanges(true));
    hook.rerender({ mode: 'show' });
    expect(push).toHaveBeenCalledOnce();
    act(() => { hook.result.current.setIsPushingChanges(false); hook.result.current.setStagedItems([]); });
    expect(hook.result.current.currentItem).toBeNull();
    expect(hook.result.current.currentItemId).toBeNull();
  });

  it('owns focused slide shortcuts while leaving text inputs and modified keys alone', async () => {
    const actions = { selectAll: vi.fn(), clearSelection: vi.fn(), duplicateSelected: vi.fn().mockRejectedValue(new Error('failed')), deleteSelected: vi.fn().mockRejectedValue(new Error('failed')) };
    function List() {
      const onKeyDown = useSlideSelectionKeyboard(actions);
      return (
        <div onKeyDown={onKeyDown} data-testid="list">
          <input aria-label="name" />
          <button type="button" aria-roledescription="sortable" aria-pressed="true" aria-label="Dragged slide" />
        </div>
      );
    }
    const { getByTestId, getByLabelText } = render(<List />);
    const list = getByTestId('list');
    expect(fireEvent.keyDown(list, { key: 'a', ctrlKey: true })).toBe(false);
    expect(actions.selectAll).toHaveBeenCalledOnce();
    fireEvent.keyDown(list, { key: 'D', metaKey: true });
    expect(actions.duplicateSelected).not.toHaveBeenCalled();
    fireEvent.keyDown(list, { key: 'd', ctrlKey: true });
    fireEvent.keyDown(list, { key: 'Backspace' });
    expect(fireEvent.keyDown(getByLabelText('Dragged slide'), { key: 'Escape', code: 'Escape' })).toBe(true);
    expect(fireEvent.keyDown(list, { key: 'Escape', code: 'Escape' })).toBe(true);
    expect(actions.clearSelection).not.toHaveBeenCalled();
    getByLabelText('Dragged slide').removeAttribute('aria-pressed');
    fireEvent.keyDown(list, { key: 'Escape' });
    fireEvent.keyDown(list, { key: 'Delete', shiftKey: true });
    fireEvent.keyDown(getByLabelText('name'), { key: 'a', ctrlKey: true });
    expect(actions.duplicateSelected).toHaveBeenCalledOnce();
    expect(actions.deleteSelected).toHaveBeenCalledOnce();
    expect(actions.clearSelection).toHaveBeenCalledOnce();
    expect(actions.selectAll).toHaveBeenCalledOnce();
    await act(async () => {});
  });
});

describe('system font discovery', () => {
  it('deduplicates and sorts discovered families while retaining a custom active font', async () => {
    fontQuery(vi.fn().mockResolvedValue([{ family: 'Zulu' }, { family: 'Alpha' }, { family: 'Zulu' }, { family: '' }]));
    const hook = renderHook(({ active }) => useSystemFonts(active), { initialProps: { active: 'Custom' } });
    await waitFor(() => expect(hook.result.current.map((font) => font.value)).toEqual(['Alpha', 'Custom', 'Zulu']));
    hook.rerender({ active: 'Alpha' });
    expect(hook.result.current).toEqual([
      { value: 'Alpha', label: 'Alpha', style: { fontFamily: 'Alpha' } },
      { value: 'Zulu', label: 'Zulu', style: { fontFamily: 'Zulu' } },
    ]);
  });

  it('keeps fallback fonts on denied or unavailable discovery and ignores late results', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    fontQuery(undefined);
    const missing = renderHook(() => useSystemFonts('Custom'));
    expect(missing.result.current.some((font) => font.value === 'Custom')).toBe(true);
    expect(warn).toHaveBeenCalled();
    missing.unmount();
    fontQuery(vi.fn().mockRejectedValue(new Error('denied')));
    const denied = renderHook(() => useSystemFonts(''));
    await waitFor(() => expect(warn).toHaveBeenCalledTimes(2));
    expect(denied.result.current.some((font) => font.value === 'Arial')).toBe(true);
    denied.unmount();
    let resolve!: (value: { family: string }[]) => void;
    fontQuery(() => new Promise((yes) => { resolve = yes; }));
    const late = renderHook(() => useSystemFonts(''));
    late.unmount();
    await act(async () => { resolve([{ family: 'Late' }]); });
  });
});
