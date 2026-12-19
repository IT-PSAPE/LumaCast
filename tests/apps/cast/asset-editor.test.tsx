// @vitest-environment jsdom
import type { PropsWithChildren } from 'react';
import { act, cleanup, fireEvent, renderHook, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestRepository, type TestRepositoryHandle } from '@lumacast/persistence-sqlite';
import {
  applyPatch, decodeOverlayCreateInput, decodeOverlayUpdateInput, decodeStageCreateInput,
  decodeStageUpdateInput, decodeThemeCreateInput, decodeThemeUpdateInput, type AppSnapshot, type SnapshotPatch,
} from '@lumacast/protocol';
import { AssetEditorProvider, useAssetEditor } from '@renderer/contexts/asset-editor/asset-editor-context';
import { useActiveEditorSource } from '@renderer/contexts/canvas/use-active-editor-source';
import { buildRenderScene } from '@renderer/rendering/build-render-scene';
import { SlideInspector } from '@renderer/features/inspector/slide-inspector';
import { StageInspector } from '@renderer/features/inspector/stage-inspector';
import { ThemeInspector } from '@renderer/features/inspector/theme-inspector';

let handle: TestRepositoryHandle;
let snapshot: AppSnapshot;
let workbenchMode: string;
let animationKind: 'fade' | 'pulse';
const context = { boundary: 'rpc', operation: 'save', path: '' };
const mutatePatch = vi.fn(async (action: () => Promise<SnapshotPatch>) => {
  snapshot = applyPatch(snapshot, await action());
  return snapshot;
});

vi.mock('@renderer/runtime/cast-gateway', () => ({
  castApi: {
    createOverlay: async (input: unknown) => handle.repository.createOverlay(decodeOverlayCreateInput(input, context)),
    updateOverlay: async (input: unknown) => handle.repository.updateOverlay(decodeOverlayUpdateInput(input, context)),
    createStage: async (input: unknown) => handle.repository.createStage(decodeStageCreateInput(input, context)),
    updateStage: async (input: unknown) => handle.repository.updateStage(decodeStageUpdateInput(input, context)),
    createTheme: async (input: unknown) => handle.repository.createTheme(decodeThemeCreateInput(input, context)),
    updateTheme: async (input: unknown) => handle.repository.updateTheme(decodeThemeUpdateInput(input, context)),
  },
}));
vi.mock('@renderer/contexts/app-context', () => ({ useCast: () => ({ snapshot, mutatePatch, setStatusText: vi.fn() }) }));
vi.mock('@renderer/contexts/workbench-context', () => ({
  useWorkbench: () => ({ state: { workbenchMode, overlayDefaults: { animationKind, durationMs: 450, autoClearDurationMs: 1500 } } }),
}));
vi.mock('@renderer/contexts/navigation-context', () => ({ useNavigation: () => ({ currentItemRef: null }) }));
vi.mock('@renderer/contexts/slide-context', () => ({ useSlides: () => ({ currentSlide: null }) }));
vi.mock('@renderer/contexts/canvas/canvas-context', () => ({ useElements: () => ({}) }));
vi.mock('@renderer/components/overlays/media-picker-dialog', () => ({ MediaPickerDialog: () => null }));

beforeEach(() => {
  handle = createTestRepository({ seed: false });
  snapshot = handle.repository.getSnapshot();
  animationKind = 'fade';
  mutatePatch.mockClear();
});
afterEach(() => {
  cleanup();
  handle.close();
  handle.cleanup();
});

function renderEditor(kind: 'overlay' | 'stage' | 'theme') {
  workbenchMode = kind + '-editor';
  const Inspector = { overlay: SlideInspector, stage: StageInspector, theme: ThemeInspector }[kind];
  function Wrapper({ children }: PropsWithChildren) {
    return <AssetEditorProvider><Inspector />{children}</AssetEditorProvider>;
  }
  return renderHook(() => {
    const editors = useAssetEditor();
    const source = useActiveEditorSource();
    return { ...editors, editor: editors[kind], preview: buildRenderScene(source.frame, source.elements).slide };
  }, { wrapper: Wrapper }).result;
}

async function choose(label: string, option: string) {
  fireEvent.keyDown(screen.getByRole('combobox', { name: label }), { key: 'ArrowDown' });
  const item = await screen.findByRole('option', { name: option });
  fireEvent.pointerDown(item);
  fireEvent.click(item);
}

describe('staged asset inspectors', () => {
  it.each(['overlay', 'stage', 'theme'] as const)('previews, saves and clears the %s background with its draft', async (kind) => {
    const result = renderEditor(kind);
    const table = { overlay: 'overlays', stage: 'stages', theme: 'presentationThemes' } as const;
    await act(async () => {
      if (kind === 'overlay') await result.current.overlay.createOverlay();
      if (kind === 'stage') await result.current.stage.createStage();
      if (kind === 'theme') result.current.theme.createTheme('presentation');
    });
    await choose('Type', 'Solid color');
    const color = { type: 'color', color: '#000000FF' };
    expect(result.current.preview.background).toEqual(color);
    expect(mutatePatch).not.toHaveBeenCalled();
    await act(async () => { await result.current.editor.pushChanges(); });
    expect(result.current.editor.hasPendingChanges).toBe(false);
    expect(result.current.preview.background).toEqual(color);
    handle.close();
    expect(handle.reopen().getSnapshot()[table[kind]][0].background).toEqual(color);

    await choose('Type', 'None');
    expect(result.current.preview.background).toBeNull();
    expect(result.current.editor.hasPendingChanges).toBe(true);
    expect(mutatePatch).toHaveBeenCalledTimes(1);
    mutatePatch.mockRejectedValueOnce(new Error('Write failed'));
    await act(async () => { await expect(result.current.editor.pushChanges()).rejects.toThrow('Write failed'); });
    expect(result.current.editor.hasPendingChanges).toBe(true);
    expect(result.current.preview.background).toBeNull();
    expect(handle.repository.getSnapshot()[table[kind]][0].background).toEqual(color);
    await act(async () => { await result.current.editor.pushChanges(); });
    expect(result.current.editor.hasPendingChanges).toBe(false);
    expect(handle.repository.getSnapshot()[table[kind]][0].background).toBeNull();
  }, 15_000);

  it.each(['fade', 'pulse'] as const)('retains the %s default on rename and duration edits', async (kind) => {
    animationKind = kind;
    const result = renderEditor('overlay');
    await act(async () => { await result.current.overlay.createOverlay(); });
    expect(screen.getByRole('combobox', { name: 'Style' }).textContent?.toLowerCase()).toBe(kind);
    const name = screen.getByRole('textbox', { name: 'Name' });
    fireEvent.change(name, { target: { value: 'Lower third' } });
    fireEvent.blur(name);
    expect(result.current.overlay.currentOverlay?.animation.kind).toBe(kind);
    const duration = screen.getByLabelText('Duration');
    fireEvent.change(duration, { target: { value: '350' } });
    fireEvent.blur(duration);
    await act(async () => { await result.current.editor.pushChanges(); });
    expect(handle.repository.getSnapshot().overlays[0]).toMatchObject({
      name: 'Lower third', animation: { kind, durationMs: 350, autoClearDurationMs: 1500 },
    });
  });
});
