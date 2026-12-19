// @vitest-environment jsdom
import type { ReactNode, DragEvent } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MediaAsset, RenderScene, SlideElement } from '@lumacast/composition';
import type { ActiveEditorSource } from '@lumacast/canvas';
import { StagePanel } from '../../../apps/cast/renderer/features/canvas/stage-panel';
import { StageViewport } from '../../../apps/cast/renderer/features/canvas/stage-viewport';
vi.mock('@renderer/runtime/cast-gateway', () => ({ castApi: { platform: 'darwin' } }));

const state = vi.hoisted(() => ({
  source: {} as ActiveEditorSource,
  selectedElement: null as SlideElement | null,
  elementDraft: null as { x: number; y: number; width: number; height: number } | null,
  assets: [] as MediaAsset[],
  editScene: {} as RenderScene,
  showScene: {} as RenderScene,
  createText: vi.fn(),
  createShape: vi.fn(),
  beginTextEdit: vi.fn(),
  createFromMedia: vi.fn(async () => undefined),
  importMedia: vi.fn(async () => undefined),
}));

vi.mock('../../../apps/cast/renderer/contexts/canvas/use-active-editor-source', () => ({
  useActiveEditorSource: () => state.source,
}));
vi.mock('../../../apps/cast/renderer/contexts/canvas/canvas-context', () => ({
  useElements: () => ({
    selectedElement: state.selectedElement, elementDraft: state.elementDraft,
    createText: state.createText, createShape: state.createShape,
    createFromMedia: state.createFromMedia, importMedia: state.importMedia,
  }),
  useRenderScenes: () => ({ editScene: state.editScene, showScene: state.showScene }),
}));
vi.mock('../../../apps/cast/renderer/contexts/use-project-content', () => ({
  useProjectContent: () => ({ mediaAssets: state.assets }),
}));
vi.mock('../../../apps/cast/renderer/components/display/scene-frame', () => ({
  SceneFrame: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
vi.mock('../../../apps/cast/renderer/features/canvas/scene-stage', () => ({
  SceneStage: ({ scene, onDrop, onDragOver, onViewportChange, beginTextEditRef }: {
    scene: RenderScene; onDrop: (event: DragEvent<HTMLDivElement>) => void;
    onDragOver: (event: DragEvent<HTMLDivElement>) => void;
    onViewportChange: (value: object) => void;
    beginTextEditRef?: { current: ((id: string) => void) | null };
  }) => (
    <div data-testid="editable-stage" onDrop={onDrop} onDragOver={onDragOver} ref={() => { if (beginTextEditRef) beginTextEditRef.current = state.beginTextEdit; }}>
      <button onClick={() => onViewportChange({
        viewportWidth: scene.width, viewportHeight: scene.height, sceneWidth: scene.width,
        sceneHeight: scene.height, sceneScale: 0.5, sceneOffsetX: 10, sceneOffsetY: 20,
      })}>Set viewport</button>
      {scene.slide.id}
    </div>
  ),
}));
vi.mock('../../../apps/cast/renderer/rendering/scene-render-stage', () => ({
  SceneRenderStage: ({ scene }: { scene: RenderScene }) => <div data-testid="read-only-stage">{scene.slide.id}</div>,
}));
vi.mock('../../../apps/cast/renderer/components/overlays/media-picker-dialog', () => ({
  MediaPickerDialog: ({ kind, assets, onConfirm, onClose, onImportAssets }: {
    kind: string; assets: MediaAsset[]; onConfirm: (assets: MediaAsset[]) => void;
    onClose: () => void; onImportAssets: (files: FileList, kind: string) => void;
  }) => (
    <div role="dialog" aria-label={kind}>
      <button onClick={() => onConfirm(assets)}>Choose assets</button>
      <button onClick={onClose}>Close picker</button>
      <button onClick={() => onImportAssets({ length: 0 } as FileList, kind)}>Import assets</button>
    </div>
  ),
}));

function source(overrides: Partial<ActiveEditorSource> = {}): ActiveEditorSource {
  return {
    mode: 'settings', entityId: null, hasSource: true, editable: true, frame: null,
    elements: [], replaceElements: () => undefined, historyKey: null, emptyStateLabel: 'No scene',
    createCapabilities: { text: true, shape: true, image: true, video: true }, meta: {}, ...overrides,
  } as ActiveEditorSource;
}

function scene(id: string): RenderScene {
  return {
    width: 800, height: 600, nodes: [],
    slide: { id, kind: 'presentation', backgroundSource: 'local', presentationId: null, lyricId: null,
      presentationThemeId: null, lyricThemeId: null, overlayThemeId: null, overlayId: null, stageId: null,
      width: 800, height: 600, notes: '', order: 0, createdAt: '', updatedAt: '' },
  };
}

function asset(id: string): MediaAsset {
  return { id, name: id, type: 'image', src: id, width: null, height: null, duration: null, codec: null, order: 0, createdAt: '', updatedAt: '' };
}

beforeEach(() => {
  vi.clearAllMocks();
  state.source = source();
  state.selectedElement = null;
  state.elementDraft = null;
  state.assets = [asset('one'), asset('two')];
  state.editScene = scene('edit');
  state.showScene = scene('show');
});
afterEach(cleanup);

describe('stage panel and viewport', () => {
  it('opens selected text from the F6 canvas target on exact Mod+Enter', () => {
    state.selectedElement = {
      id: 'text', slideId: 'slide', type: 'text', x: 0, y: 0, width: 100, height: 50,
      rotation: 0, opacity: 1, zIndex: 0, layer: 'content', createdAt: '', updatedAt: '',
      payload: { text: 'Text', fontFamily: 'Arial', fontSize: 20, color: '#fff', alignment: 'left' },
    };
    render(<StagePanel />);
    const canvas = screen.getByLabelText('Canvas');
    canvas.focus();
    fireEvent.keyDown(canvas, { key: 'Enter', ctrlKey: true });
    fireEvent.keyDown(canvas, { key: 'Enter', metaKey: true, shiftKey: true });
    expect(state.beginTextEdit).not.toHaveBeenCalled();
    fireEvent.keyDown(canvas, { key: 'Enter', metaKey: true });
    expect(state.beginTextEdit).toHaveBeenCalledWith('text');
  });

  it('inserts from the focused canvas with plain non-repeating keys', () => {
    render(<StagePanel />);
    const canvas = screen.getByLabelText('Canvas');
    fireEvent.keyDown(canvas, { key: 't', metaKey: true });
    fireEvent.keyDown(canvas, { key: 't', repeat: true });
    expect(state.createText).not.toHaveBeenCalled();
    fireEvent.keyDown(canvas, { key: 't' });
    fireEvent.keyDown(canvas, { key: 'r' });
    expect(state.createText).toHaveBeenCalledOnce();
    expect(state.createShape).toHaveBeenCalledOnce();
    fireEvent.keyDown(canvas, { key: 'i' });
    expect(screen.getByRole('dialog', { name: 'image' })).toBeTruthy();
  });

  it('creates elements and manages media picker import, confirmation and dismissal', () => {
    render(<StagePanel />);
    fireEvent.click(screen.getByRole('button', { name: 'Add text' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add shape' }));
    expect(state.createText).toHaveBeenCalledOnce();
    expect(state.createShape).toHaveBeenCalledOnce();
    expect(screen.getByText('X: --')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Add image' }));
    expect(screen.getByRole('dialog', { name: 'image' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Import assets' }));
    expect(state.importMedia).toHaveBeenCalledWith(expect.objectContaining({ length: 0 }), 'image', { rejectOnNoImports: true });
    fireEvent.click(screen.getByRole('button', { name: 'Choose assets' }));
    expect(state.createFromMedia).toHaveBeenNthCalledWith(1, state.assets[0], 200, 200);
    expect(state.createFromMedia).toHaveBeenNthCalledWith(2, state.assets[1], 240, 240);
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Add video' }));
    expect(screen.getByRole('dialog', { name: 'video' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Close picker' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  }, 30000);

  it('shows draft geometry and only creation actions allowed by the source', () => {
    state.elementDraft = { x: 10.6, y: 20, width: 30, height: 40 };
    state.source = source({ createCapabilities: { text: false, shape: false, image: true, video: false } });
    render(<StagePanel />);
    expect(screen.getByText('X: 11')).toBeTruthy();
    expect(screen.getByText('H: 40')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Add text' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Add image' })).toBeTruthy();
  });

  it('shows the empty state without an editable source and renders the read-only scene separately', () => {
    state.source = source({ hasSource: false, editable: false });
    const panel = render(<StagePanel />);
    expect(screen.getByText('No scene')).toBeTruthy();
    expect(screen.queryByTestId('editable-stage')).toBeNull();
    panel.unmount();
    render(<StageViewport />);
    expect(screen.getByTestId('read-only-stage').textContent).toBe('show');
  });

  it('maps media drops through the viewport and rejects malformed payloads', () => {
    render(<StageViewport />);
    const stage = screen.getByTestId('editable-stage');
    expect(stage.textContent).toContain('edit');
    fireEvent.click(screen.getByRole('button', { name: 'Set viewport' }));
    vi.spyOn(stage, 'getBoundingClientRect').mockReturnValue({
      left: 0, top: 0, width: 800, height: 600, right: 800, bottom: 600, x: 0, y: 0, toJSON: () => ({}),
    });
    const over = new Event('dragover', { bubbles: true, cancelable: true });
    fireEvent(stage, over);
    expect(over.defaultPrevented).toBe(true);
    const drop = new MouseEvent('drop', { bubbles: true, cancelable: true, clientX: 100, clientY: 120 });
    Object.defineProperty(drop, 'dataTransfer', { value: { getData: () => JSON.stringify(state.assets[0]) } });
    fireEvent(stage, drop);
    expect(state.createFromMedia).toHaveBeenCalledWith(state.assets[0], 180, 200);
    fireEvent.drop(stage, { dataTransfer: { getData: () => '{bad' } });
    fireEvent.drop(stage, { dataTransfer: { getData: () => '' } });
    expect(state.createFromMedia).toHaveBeenCalledOnce();
  });
});
