// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ItemRef } from '@lumacast/composition';
import { resetBundleImportState, useBundleImport } from '../../../apps/cast/renderer/features/items/bundle-import';
import { runDeckItemShortcut, useDeckShortcutBindings, useDeckShortcutTarget } from '../../../apps/cast/renderer/features/items/deck-shortcuts';

const fixtures = vi.hoisted(() => ({
  choose: vi.fn(),
  inspect: vi.fn(),
  finalize: vi.fn(),
  mutate: vi.fn(),
  status: vi.fn(),
}));
vi.mock('../../../apps/cast/renderer/contexts/app-context', () => ({
  useCast: () => ({ mutateWithResult: fixtures.mutate, setStatusText: fixtures.status }),
}));
vi.mock('@renderer/runtime/cast-gateway', () => ({
  castApi: {
    chooseBundleImportPath: fixtures.choose,
    inspectImportBundle: fixtures.inspect,
    finalizeImportBundle: fixtures.finalize,
  },
}));
vi.mock('../../../apps/cast/renderer/contexts/use-project-content', () => ({
  itemRefKey: (ref: ItemRef) => `${ref.type}:${ref.id}`,
}));

beforeEach(() => {
  vi.resetAllMocks();
  resetBundleImportState();
});
afterEach(() => {
  cleanup();
  resetBundleImportState();
});

describe('file shortcuts', () => {
  it('reviews even a conflict-free file before writing', async () => {
    fixtures.choose.mockResolvedValue('/tmp/service.cst');
    fixtures.inspect.mockResolvedValue({ exportedAt: 'today', contentCount: 2, conflicts: [], connections: [] });
    fixtures.finalize.mockResolvedValue({ snapshot: { mediaAssets: [] }, pending: [] });
    fixtures.mutate.mockImplementation(async (action) => (await action()).result);
    const hook = renderHook(useBundleImport);
    await act(async () => { await hook.result.current.actions.chooseAndReview(); });
    expect(hook.result.current.state.review).toMatchObject({ filePath: '/tmp/service.cst', inspection: { contentCount: 2 } });
    expect(fixtures.finalize).not.toHaveBeenCalled();
    await act(async () => { await hook.result.current.actions.confirm(); });
    expect(fixtures.finalize).toHaveBeenCalledWith('/tmp/service.cst', { decisions: [], connections: [] });
    expect(hook.result.current.state.review).toBeNull();
  });

  it('does nothing after cancelling the file picker or review', async () => {
    fixtures.choose.mockResolvedValueOnce(null).mockResolvedValueOnce('/tmp/service.cst');
    fixtures.inspect.mockResolvedValue({ exportedAt: 'today', contentCount: 1, conflicts: [], connections: [] });
    const hook = renderHook(useBundleImport);
    await act(async () => { await hook.result.current.actions.chooseAndReview(); });
    expect(fixtures.inspect).not.toHaveBeenCalled();
    await act(async () => { await hook.result.current.actions.chooseAndReview(); });
    act(() => hook.result.current.actions.cancel());
    expect(hook.result.current.state.review).toBeNull();
    expect(fixtures.finalize).not.toHaveBeenCalled();
  });

  it('reports unreadable files without importing', async () => {
    fixtures.choose.mockResolvedValue('/tmp/bad.cst');
    fixtures.inspect.mockRejectedValue(new Error('Unreadable file'));
    const hook = renderHook(useBundleImport);
    await act(async () => { await hook.result.current.actions.chooseAndReview(); });
    expect(hook.result.current.state.error).toBe('Unreadable file');
    expect(fixtures.status).toHaveBeenCalledWith('Unreadable file');
    expect(fixtures.finalize).not.toHaveBeenCalled();
  });

  it('routes Deck actions only while the Deck owns focus', () => {
    const refs: ItemRef[] = [{ type: 'lyric', id: 'a' }, { type: 'presentation', id: 'b' }];
    const onShortcut = vi.fn(() => true);
    const observer = renderHook(useDeckShortcutTarget);
    const binding = renderHook(({ selection }) => useDeckShortcutBindings(selection, onShortcut), {
      initialProps: { selection: null as readonly ItemRef[] | null },
    });
    expect(observer.result.current).toBeNull();
    binding.rerender({ selection: [] });
    expect(observer.result.current).toEqual([]);
    binding.rerender({ selection: refs });
    expect(observer.result.current).toEqual(refs);
    expect(runDeckItemShortcut('duplicate')).toBe(true);
    expect(onShortcut).toHaveBeenCalledWith('duplicate', refs);
    binding.unmount();
    expect(observer.result.current).toBeNull();
    expect(runDeckItemShortcut('export')).toBe(false);
  });
});
