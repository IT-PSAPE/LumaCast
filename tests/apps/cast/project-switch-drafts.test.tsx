// @vitest-environment jsdom
import type { PropsWithChildren } from 'react';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SlideElement } from '@lumacast/composition';
import { createTestRepository, type TestRepositoryHandle } from '@lumacast/persistence-sqlite';
import { SESSION_OFF, type AppSnapshot, type SessionState, type SnapshotPatch } from '@lumacast/protocol';
import { useCast } from '../../../apps/cast/renderer/contexts/app-context';
import { useAppStore } from '../../../apps/cast/renderer/contexts/app-store';
import { AssetEditorProvider, useDeckEditor, useOverlayEditor } from '../../../apps/cast/renderer/contexts/asset-editor/asset-editor-context';
import { createTextElement } from '../../../apps/cast/renderer/contexts/element/element-factory';
import { useElementInspectorSync } from '../../../apps/cast/renderer/contexts/element/use-element-inspector-sync';
import { setSessionNotifier } from '../../../apps/cast/renderer/contexts/session/session-store';
import { useStableActions } from '../../../apps/cast/renderer/contexts/use-stable-actions';

const DROPPED = 'The project changed, so the last edit was not saved.';
let database: TestRepositoryHandle;
let library: AppSnapshot;
let mode: string;
let said: string[];
const remote = vi.hoisted(() => ({
  getSnapshot: vi.fn(), deleteElementsBatch: vi.fn(), updateOverlay: vi.fn(), updateElement: vi.fn(), updateElementsBatch: vi.fn(),
}));
vi.mock('@renderer/runtime/cast-gateway', () => ({ castApi: remote, readProject: () => remote.getSnapshot(), guarded: vi.fn() }));
vi.mock('../../../apps/cast/renderer/contexts/workbench-context', () => ({
  useWorkbench: () => ({ state: { workbenchMode: mode, overlayDefaults: {} } }),
}));

const joining: SessionState = { phase: 'joining', listingId: 'listing', listings: [], sessionName: 'Sunday', hostName: 'Desk', code: null, stage: 'copying' };
const active = (epoch: number, hostId: string): SessionState => ({
  phase: 'active', sessionId: 'session', sessionName: 'Sunday', epoch, selfId: 'a',
  roster: { hostId, members: [], owners: { show: hostId, stream: hostId, automation: hostId } },
  connection: 'connected', joinRequests: [], people: [], invitations: [], roleRequests: [], clockOffsetMs: 0, pendingMedia: 0,
});
const store = () => useAppStore.getState();
/** The host has a project with the same rows in it, as after opening the same backup on both machines. */
function join() {
  store().handleSessionState(joining);
  store().handleSessionProject({ kind: 'reset', epoch: 1, seq: 0, snapshot: structuredClone(library) });
  store().handleSessionState(active(1, 'host'));
}
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
function Wrapper({ children }: PropsWithChildren) { return <AssetEditorProvider>{children}</AssetEditorProvider>; }

beforeEach(async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  database = createTestRepository({ seed: false });
  const repo = database.repository;
  repo.createOverlay({ name: 'Welcome', elements: [] });
  const deck = repo.createPresentation('Deck').upserts.presentations![0];
  const slideId = repo.createSlide({ presentationId: deck.id }).upserts.slides![0].id;
  repo.createElementsBatch([{ ...createTextElement(slideId), slideId }]);
  library = repo.getSnapshot();
  for (const call of Object.values(remote)) call.mockReset();
  remote.getSnapshot.mockImplementation(async () => structuredClone(library));
  for (const call of [remote.updateOverlay, remote.updateElement, remote.updateElementsBatch]) {
    call.mockResolvedValue({ version: 0, upserts: {}, deletes: {} });
  }
  said = [];
  setSessionNotifier((reason) => said.push(reason));
  store().handleSessionState(SESSION_OFF);
  await store().retrySnapshotLoad();
});
afterEach(async () => {
  cleanup();
  store().handleSessionState(SESSION_OFF);
  await new Promise((resolve) => setTimeout(resolve));
  database.close();
  database.cleanup();
  vi.restoreAllMocks();
});

describe('editors left open while the project changes', () => {
  function openOverlay() {
    mode = 'overlay-editor';
    const view = renderHook(() => useOverlayEditor(), { wrapper: Wrapper });
    act(() => view.result.current.updateOverlayDraft({ id: library.overlays[0].id, name: 'Mine' }));
    expect(view.result.current.hasPendingChanges).toBe(true);
    return view;
  }

  it.each(['joining', 'leaving'])('drops a staged editor\'s changes on %s, and says so once', async (move) => {
    if (move === 'leaving') act(join);
    const { result, rerender } = openOverlay();
    const heldUpdate = result.current.updateOverlayDraft;
    act(() => { if (move === 'leaving') store().handleSessionState(SESSION_OFF); else join(); });
    await settle();
    expect(result.current).toMatchObject({ hasPendingChanges: false, canUndo: false });
    expect(result.current.overlays[0].name).toBe('Welcome');
    act(() => heldUpdate({ id: library.overlays[0].id, name: 'Late' }));
    expect(result.current.hasPendingChanges).toBe(false);
    mode = 'show';
    rerender();
    await settle();
    expect(remote.updateOverlay).not.toHaveBeenCalled();
    expect(said).toEqual([DROPPED]);
  });

  it('keeps and saves them through a takeover', async () => {
    act(join);
    const { result, rerender } = openOverlay();
    act(() => {
      store().handleSessionState(active(2, 'b'));
      store().handleSessionProject({ kind: 'reset', epoch: 2, seq: 0, snapshot: structuredClone(library) });
    });
    expect(result.current.hasPendingChanges).toBe(true);
    mode = 'show';
    rerender();
    await settle();
    expect(remote.updateOverlay).toHaveBeenCalledWith(expect.objectContaining({ name: 'Mine' }));
    expect(said).toEqual([]);
  });

  it('drops staged slides', async () => {
    mode = 'item-editor';
    const { result, rerender } = renderHook(() => useDeckEditor(), { wrapper: Wrapper });
    const [element] = library.slideElements;
    act(() => result.current.replaceSlideElements(element.slideId, [{ ...element, x: 77 }], [element]));
    expect(result.current.hasPendingChanges).toBe(true);
    act(join);
    expect(result.current).toMatchObject({ hasPendingChanges: false, canUndo: false });
    mode = 'show';
    rerender();
    await settle();
    expect(remote.updateElement).not.toHaveBeenCalled();
    expect(said).toEqual([DROPPED]);
  });

  it('does not save what was being typed over the same object of the next project', async () => {
    const [element] = library.slideElements;
    const save = vi.fn(async () => {});
    const draftElements = {};
    const setDraftElements = vi.fn();
    const base: SlideElement[] = [element];
    const { result } = renderHook(() => useElementInspectorSync({
      selectedElementId: element.id, sourceKey: 'slide', isMultiSelection: false, baseElements: base, isCanvasInteracting: false,
      draftElements, setDraftElements, saveElementUpdate: save,
    }));
    act(() => result.current.setElementDraft((current) => ({ ...current!, x: 77 })));
    act(join);
    expect(result.current.elementDraft?.x).toBe(element.x);
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 150)); });
    expect(save).not.toHaveBeenCalled();
  });
});

describe('a slide two operators edit', () => {
  const REMOVED = 'Another operator deleted what you were editing.';
  const commit = (patch: SnapshotPatch): SnapshotPatch => ({ ...patch, version: ++seq });
  const deliver = (patch: SnapshotPatch) => store().handleSessionProject({ epoch: 1, seq: patch.version, kind: 'patch', patch });
  let seq: number;
  let element: SlideElement;
  beforeEach(() => {
    seq = 0;
    mode = 'item-editor';
    [element] = library.slideElements;
    act(join);
  });
  function moveDown() {
    const view = renderHook(() => useDeckEditor(), { wrapper: Wrapper });
    act(() => view.result.current.replaceSlideElements(element.slideId, [{ ...element, y: element.y + 20 }], [element]));
    return view;
  }

  it('keeps both operators\' changes to one element', async () => {
    const { result } = moveDown();
    act(() => deliver(commit(database.repository.updateElement({ id: element.id, x: element.x + 20 }))));
    expect(result.current.getSlideElements(element.slideId)[0]).toMatchObject({ x: element.x + 20, y: element.y + 20 });
    remote.updateElement.mockImplementation(async (input) => {
      const patch = commit(database.repository.updateElement(input));
      setTimeout(() => deliver(patch));
      return patch;
    });
    await act(async () => { await result.current.pushChanges(); });
    expect(remote.updateElement).toHaveBeenCalledWith({ id: element.id, y: element.y + 20 });
    expect(database.repository.getSnapshot().slideElements[0]).toMatchObject({ x: element.x + 20, y: element.y + 20 });
    expect(result.current.hasPendingChanges).toBe(false);
    expect(said).toEqual([]);
  });

  it.each(['the element', 'its slide'])('says once that another operator deleted %s', async (what) => {
    const { result } = moveDown();
    await act(async () => deliver(commit(what === 'its slide'
      ? database.repository.deleteSlide(element.slideId) : database.repository.deleteElementsBatch([element.id]))));
    await settle();
    expect(result.current.hasPendingChanges).toBe(false);
    expect(said).toEqual([REMOVED]);
  });

  it('says it when the deletion lands during a save', async () => {
    moveDown();
    let finish!: () => void;
    const saving = store().mutatePatch(async () => {
      await new Promise<void>((resolve) => { finish = resolve; });
      return { version: 0, upserts: {}, deletes: {} };
    });
    await settle();
    await act(async () => deliver(commit(database.repository.deleteElementsBatch([element.id]))));
    await settle();
    expect(said).toEqual([]);
    await act(async () => { finish(); await saving; });
    expect(said).toEqual([REMOVED]);
  });

  it('says nothing about an untouched element or this operator\'s own deletion', async () => {
    const { result, unmount } = renderHook(() => useDeckEditor(), { wrapper: Wrapper });
    const added = commit(database.repository.createElementsBatch([{ ...createTextElement(element.slideId), slideId: element.slideId }]));
    act(() => deliver(added));
    const [other] = added.upserts.slideElements!.filter((row) => row.id !== element.id);
    act(() => result.current.replaceSlideElements(element.slideId, [{ ...element, y: 1 }, other], [element, other]));
    await act(async () => deliver(commit(database.repository.deleteElementsBatch([other.id]))));
    await act(async () => {
      await store().mutatePatch(async () => {
        const patch = commit(database.repository.deleteSlide(element.slideId));
        setTimeout(() => deliver(patch));
        return patch;
      });
    });
    await settle();
    expect(result.current.hasPendingChanges).toBe(false);
    expect(said).toEqual([]);
    unmount();
  });
});

describe('work that outlasts the project it was started on', () => {
  it('stops at the next step, also behind stable callbacks', async () => {
    const { result } = renderHook(() => {
      const { mutatePatch } = useCast();
      return useStableActions({ write: (sent: () => void) => mutatePatch(async () => { sent(); return { version: 0, upserts: {}, deletes: {} }; }) });
    });
    const started = result.current;
    const sent = vi.fn();
    await act(async () => { await started.write(sent); });
    act(join);
    await act(async () => { await expect(started.write(sent)).rejects.toThrow(DROPPED); });
    expect(sent).toHaveBeenCalledTimes(1);
    await act(async () => { await result.current.write(sent); });
    expect(sent).toHaveBeenCalledTimes(2);
    expect(said).toEqual([DROPPED]);
  });
});
