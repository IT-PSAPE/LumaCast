// @vitest-environment jsdom
import { useRef, useSyncExternalStore, type PropsWithChildren } from 'react';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestRepository, type TestRepositoryHandle } from '@lumacast/persistence-sqlite';
import {
  applyPatch, decodeThemeCreateInput, decodeThemeUpdateInput, type AppSnapshot, type SnapshotPatch,
} from '@lumacast/protocol';
import { AssetEditorProvider, useThemeEditor } from '../../../apps/cast/renderer/contexts/asset-editor/asset-editor-context';
import { useProjectContent } from '../../../apps/cast/renderer/contexts/use-project-content';
import { useThemeFamily } from '../../../apps/cast/renderer/contexts/asset-editor/use-theme-family';
import { useThemeEditorValue } from '../../../apps/cast/renderer/contexts/asset-editor/use-theme-editor';
import { createTextElement, newSlideShapeElement } from '../../../apps/cast/renderer/contexts/element/element-factory';

let repository: TestRepositoryHandle;
let snapshot: AppSnapshot;
let mode: 'theme-editor' | 'show';
const context = { boundary: 'rpc', operation: 'theme', path: '' };
const status = vi.fn();
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
const getSnapshot = () => snapshot;
const mutatePatch = vi.fn(async (action: () => Promise<SnapshotPatch>) => {
  snapshot = applyPatch(snapshot, await action());
  for (const listener of listeners) listener();
  return snapshot;
});
const remote = vi.hoisted(() => ({
  applyThemeToItem: vi.fn(), applyThemeToOverlay: vi.fn(), detachThemeFromItem: vi.fn(), syncThemeToLinkedItems: vi.fn(),
}));
vi.mock('@renderer/runtime/cast-gateway', () => ({
  castApi: {
    ...remote,
    createTheme: async (input: unknown) => repository.repository.createTheme(decodeThemeCreateInput(input, context)),
    updateTheme: async (input: unknown) => repository.repository.updateTheme(decodeThemeUpdateInput(input, context)),
    deleteTheme: async (id: string, type: 'presentation' | 'lyric' | 'overlay') => repository.repository.deleteTheme(id, type),
    setThemeOrder: async (id: string, type: 'presentation' | 'lyric' | 'overlay', order: number) => repository.repository.setThemeOrder(id, type, order),
  },
}));
vi.mock('../../../apps/cast/renderer/contexts/app-context', () => ({
  useCast: () => ({ snapshot: useSyncExternalStore(subscribe, getSnapshot), mutatePatch, setStatusText: status }),
}));
vi.mock('../../../apps/cast/renderer/contexts/workbench-context', () => ({
  useWorkbench: () => ({ state: { workbenchMode: mode, overlayDefaults: {} } }),
}));

function Wrapper({ children }: PropsWithChildren) { return <AssetEditorProvider>{children}</AssetEditorProvider>; }
beforeEach(() => {
  repository = createTestRepository({ seed: false });
  snapshot = repository.repository.getSnapshot();
  mode = 'theme-editor';
  vi.clearAllMocks();
});
afterEach(() => { cleanup(); repository.close(); repository.cleanup(); });

describe('theme editor lifecycle', () => {
  it.each(['presentation', 'lyric', 'overlay'] as const)('creates, duplicates, renames and removes %s themes', async (type) => {
    const { result } = renderHook(() => ({ theme: useThemeEditor(), content: useProjectContent() }), { wrapper: Wrapper });
    act(() => result.current.theme.createTheme(type));
    const original = result.current.theme.currentTheme!;
    expect(original.name).toMatch(/^New /);
    expect(result.current.theme.themeType).toBe(type);
    expect(result.current.theme.hasPendingChanges).toBe(true);
    expect(mutatePatch).not.toHaveBeenCalled();
    act(() => result.current.theme.duplicateTheme(original.id));
    const copy = result.current.theme.currentTheme!;
    expect(copy.name).toBe(original.name + ' Copy');
    expect(copy.elements.map((element) => element.id)).not.toEqual(original.elements.map((element) => element.id));
    act(() => result.current.theme.renameTheme(copy.id, 'Renamed'));
    await act(async () => { await result.current.theme.pushChanges(); });
    expect(result.current.theme.hasPendingChanges).toBe(false);
    const saved = result.current.theme.themesByType[type];
    expect(saved.map((theme) => theme.name)).toEqual([original.name, 'Renamed']);
    expect(await result.current.theme.resolveThemeIdForMutation(copy.id)).toBe(saved[1].id);
    await act(async () => { await result.current.theme.reorderTheme(saved[1].id, 0); });
    expect(result.current.theme.themesByType[type][0].id).toBe(saved[1].id);
    act(() => result.current.theme.deleteTheme(saved[0].id));
    await act(async () => { await result.current.theme.pushChanges(); });
    expect(result.current.theme.themesByType[type].map((theme) => theme.name)).toEqual(['Renamed']);
  });

  it('saves only this operator\'s theme changes over what others did meanwhile', async () => {
    const input = (name: string) => decodeThemeCreateInput({ name, themeType: 'presentation', width: 1920, height: 1080, elements: [] }, context);
    const [mine, theirs] = ['Mine', 'Theirs'].map((name) => repository.repository.createTheme(input(name)).upserts.presentationThemes![0].id);
    snapshot = repository.repository.getSnapshot();
    const { result } = renderHook(() => useThemeEditor(), { wrapper: Wrapper });
    act(() => result.current.deleteTheme(mine));
    act(() => result.current.createTheme('presentation'));
    await act(async () => { await mutatePatch(async () => repository.repository.createTheme(input('Added by them'))); });
    await act(async () => {
      await mutatePatch(async () => repository.repository.updateTheme(decodeThemeUpdateInput({ id: theirs, themeType: 'presentation', name: 'Renamed by them' }, context)));
    });
    await act(async () => { await result.current.pushChanges(); });
    expect(snapshot.presentationThemes.map((theme) => theme.name)).toEqual(['Renamed by them', 'Added by them', 'New Presentation Theme']);
    expect(result.current.currentTheme?.name).toBe('New Presentation Theme');
  });

  it('keeps a theme and an element another operator added just before the first edit', async () => {
    const input = (name: string) => decodeThemeCreateInput({ name, themeType: 'presentation', width: 1920, height: 1080, elements: [createTextElement('theme')] }, context);
    const mine = repository.repository.createTheme(input('Mine')).upserts.presentationThemes![0];
    snapshot = repository.repository.getSnapshot();
    const { result } = renderHook(() => useThemeEditor(), { wrapper: Wrapper });
    // What an open rename field or the canvas holds from before their change.
    const { renameTheme, replaceThemeElements } = result.current;
    const shown = result.current.currentTheme!.elements;
    await act(async () => { await mutatePatch(async () => repository.repository.createTheme({ ...input('Theirs'), elements: [] })); });
    await act(async () => {
      await mutatePatch(async () => repository.repository.updateTheme(decodeThemeUpdateInput({
        id: mine.id, themeType: 'presentation', elements: [...shown, { ...createTextElement('theme'), id: 'theirs' }],
      }, context)));
    });
    act(() => renameTheme(mine.id, 'Renamed'));
    act(() => replaceThemeElements(shown.map((row) => ({ ...row, x: 50 })), shown));
    await act(async () => { await result.current.pushChanges(); });
    expect(snapshot.presentationThemes.map((theme) => [theme.name, theme.elements.map((row) => row.id)]))
      .toEqual([['Renamed', [shown[0].id, 'theirs']], ['Theirs', []]]);
    expect(snapshot.presentationThemes[0].elements[0].x).toBe(50);
  });

  it('resolves staged theme IDs before applying, syncing and detaching', async () => {
    snapshot = applyPatch(snapshot, repository.repository.createPresentation('Deck'));
    const itemRef = { type: 'presentation' as const, id: snapshot.presentations[0].id };
    remote.applyThemeToItem.mockImplementation((id, ref) => repository.repository.applyThemeToItem(id, ref));
    remote.applyThemeToOverlay.mockImplementation((id, overlayId) => repository.repository.applyThemeToOverlay(id, overlayId));
    remote.detachThemeFromItem.mockImplementation((ref) => repository.repository.detachThemeFromItem(ref));
    remote.syncThemeToLinkedItems.mockImplementation((id, type) => repository.repository.syncThemeToLinkedItems(id, type));
    const { result } = renderHook(() => useThemeEditor(), { wrapper: Wrapper });
    act(() => result.current.createTheme('presentation'));
    const temporaryId = result.current.currentThemeId!;
    await act(async () => {
      await Promise.all([
        result.current.applyThemeToTarget(temporaryId, { type: 'item', itemRef }),
        result.current.applyThemeToTarget(temporaryId, { type: 'item', itemRef }),
      ]);
    });
    const persistedId = snapshot.presentationThemes[0].id;
    expect(remote.applyThemeToItem).toHaveBeenCalledTimes(1);
    expect(remote.applyThemeToItem).toHaveBeenCalledWith(persistedId, itemRef);
    expect(snapshot.presentations[0].themeId).toBe(persistedId);
    await act(async () => { await result.current.syncLinkedItems(persistedId, 'presentation'); });
    expect(remote.syncThemeToLinkedItems).toHaveBeenCalledWith(persistedId, 'presentation');
    await act(async () => { await result.current.detachThemeFromItem(itemRef); });
    expect(snapshot.presentations[0].themeId).toBeNull();
    expect(remote.detachThemeFromItem).toHaveBeenCalledWith(itemRef);

    snapshot = applyPatch(snapshot, repository.repository.createOverlay({
      name: 'Overlay', elements: [], animation: { kind: 'none', durationMs: 0 },
    }));
    act(() => result.current.createTheme('overlay'));
    const overlayThemeId = result.current.currentThemeId!;
    await act(async () => { await result.current.applyThemeToTarget(overlayThemeId, { type: 'overlay', overlayId: snapshot.overlays[0].id }); });
    expect(remote.applyThemeToOverlay).toHaveBeenCalledWith(snapshot.overlayThemes[0].id, snapshot.overlays[0].id);
  });

  it('duplicates nested theme elements with distinct names and saves edits', async () => {
    const { result } = renderHook(() => useThemeEditor(), { wrapper: Wrapper });
    act(() => result.current.replaceThemeElements([], []));
    act(() => result.current.createTheme('presentation'));
    const id = result.current.currentThemeId!;
    const child = createTextElement('theme');
    const group = { ...newSlideShapeElement('theme'), type: 'group' as const, payload: { children: [child] } };
    act(() => result.current.updateThemeDraft({ id, elements: [group], background: { type: 'color', color: '#123456' } }));
    act(() => result.current.duplicateTheme(id));
    act(() => result.current.duplicateTheme(id));
    act(() => result.current.duplicateTheme(id));
    expect(result.current.themes.map((theme) => theme.name)).toEqual([
      'New Presentation Theme', 'New Presentation Theme Copy', 'New Presentation Theme Copy 2', 'New Presentation Theme Copy 3',
    ]);
    const copy = result.current.currentTheme!;
    const copyGroup = copy.elements[0];
    expect(copyGroup.id).not.toBe(group.id);
    expect(copyGroup.payload).toMatchObject({ children: [expect.objectContaining({ slideId: copy.slideId })] });
    expect(copyGroup.payload).not.toEqual(group.payload);
    expect(copy.background).toEqual({ type: 'color', color: '#123456' });
    act(() => result.current.requestNameFocus(id));
    expect(result.current.nameFocusRequest).toBe(1);
    await act(async () => { await result.current.pushChanges(); });
    const saved = result.current.currentTheme!;
    act(() => result.current.renameTheme(saved.id, saved.name));
    await act(async () => { await result.current.pushChanges(); });
    expect(result.current.hasPendingChanges).toBe(false);
    act(() => result.current.renameTheme(saved.id, 'Saved on exit'));
    await act(async () => { await result.current.pushChanges(); });
    expect(snapshot.presentationThemes.find((theme) => theme.id === saved.id)?.name).toBe('Saved on exit');
  });

  it('automatically pushes theme drafts when leaving the editor', async () => {
    const { result, rerender } = renderHook(({ mode }) => {
      const current = useSyncExternalStore(subscribe, getSnapshot);
      const ids = useRef(new Map<string, string>());
      return useThemeFamily('presentation', current.presentationThemes, mode, mutatePatch, status, ids);
    }, { initialProps: { mode: 'theme-editor' as 'theme-editor' | 'show' } });
    act(() => result.current.createTheme());
    expect(result.current.hasPendingChanges).toBe(true);
    rerender({ mode: 'show' });
    await waitFor(() => expect(snapshot.presentationThemes).toHaveLength(1));
    await waitFor(() => expect(result.current.hasPendingChanges).toBe(false));
  });

  it('keeps an automatically pushed theme available for retry after a failure', async () => {
    const { result, rerender } = renderHook(({ mode }) => {
      const current = useSyncExternalStore(subscribe, getSnapshot);
      const ids = useRef(new Map<string, string>());
      return useThemeFamily('presentation', current.presentationThemes, mode, mutatePatch, status, ids);
    }, { initialProps: { mode: 'theme-editor' as 'theme-editor' | 'show' } });
    act(() => result.current.createTheme());
    mutatePatch.mockRejectedValueOnce(new Error('Write failed'));
    rerender({ mode: 'show' });
    await waitFor(() => {
      expect(mutatePatch).toHaveBeenCalledTimes(1);
      expect(result.current.isPushingChanges).toBe(false);
    });
    expect(result.current.hasPendingChanges).toBe(true);
    await act(async () => { await result.current.pushChanges(); });
    expect(snapshot.presentationThemes).toHaveLength(1);
    expect(result.current.hasPendingChanges).toBe(false);
  });

  it('opens families and resolves item themes from staged and persisted collections', async () => {
    const { result } = renderHook(() => useThemeEditorValue({
      persistedPresentationThemes: snapshot.presentationThemes,
      persistedLyricThemes: snapshot.lyricThemes,
      persistedOverlayThemes: snapshot.overlayThemes,
      workbenchMode: 'theme-editor',
      presentationsById: new Map(), lyricsById: new Map(),
      pushDeckChangesRef: { current: async () => {} }, mutatePatch, setStatusText: status,
    }));
    act(() => result.current.themeValue.createTheme('lyric'));
    const lyricId = result.current.themeValue.currentThemeId!;
    expect(result.current.themeForItem({ type: 'lyric', id: 'song' }, lyricId)?.id).toBe(lyricId);
    expect(result.current.themeForItem({ type: 'presentation', id: 'deck' }, lyricId)).toBeNull();
    act(() => result.current.themeValue.createTheme('presentation'));
    const presentationId = result.current.themeValue.currentThemeId!;
    act(() => result.current.themeValue.openThemeEditor('lyric', lyricId));
    expect(result.current.themeValue.themeType).toBe('lyric');
    expect(result.current.themeForItem({ type: 'presentation', id: 'deck' }, presentationId)?.id).toBe(presentationId);
    await act(async () => { await expect(result.current.themeValue.syncLinkedItems('', 'lyric')).rejects.toThrow('Failed to resolve theme'); });
  });

  it('keeps failed drafts for retry and skips unknown theme actions', async () => {
    const { result } = renderHook(() => useThemeEditor(), { wrapper: Wrapper });
    act(() => {
      result.current.createTheme('lyric');
      result.current.duplicateTheme('missing');
      result.current.renameTheme('missing', 'Ignored');
      result.current.deleteTheme('missing');
    });
    const id = result.current.currentThemeId!;
    mutatePatch.mockRejectedValueOnce(new Error('Disk full'));
    await act(async () => { await expect(result.current.pushChanges()).rejects.toThrow('Disk full'); });
    expect(result.current.hasPendingChanges).toBe(true);
    expect(result.current.isPushingChanges).toBe(false);
    await act(async () => { await result.current.pushChanges(); });
    expect(result.current.hasPendingChanges).toBe(false);
    expect(await result.current.resolveThemeIdForMutation(id)).toBe(result.current.currentThemeId);
    expect(await result.current.resolveThemeIdForMutation('unknown')).toBe('unknown');
  });
});
