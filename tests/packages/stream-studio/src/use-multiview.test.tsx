import { act, cleanup, renderHook } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useMultiview } from '../../../../packages/stream-studio/src/features/multiview/use-multiview';
import type { openCanvasProjector } from '../../../../packages/stream-studio/src/popout/projector-window';
import type { openMultiviewWindow } from '../../../../packages/stream-studio/src/popout/multiview-window';
import type { StreamProject } from '@lumacast/stream-model';

const projectorWindowMocks = vi.hoisted(() => ({
  closeProjectorWindow: vi.fn(),
  createProjectorWindowSession: vi.fn(() => ({ popup: null, stream: null, onFeedStateChange: null, animationFrameId: null, watcherId: null, generation: 0 })),
  openCanvasProjector: vi.fn<typeof openCanvasProjector>(() => true),
}));

const multiviewWindowMocks = vi.hoisted(() => ({
  multiviewTileCapacityFor: vi.fn(() => 8 as const),
  openMultiviewWindow: vi.fn<typeof openMultiviewWindow>(() => ({ close: vi.fn(), isOpen: vi.fn(() => false) })),
}));

vi.mock('../../../../packages/stream-studio/src/popout/projector-window', () => projectorWindowMocks);
vi.mock('../../../../packages/stream-studio/src/popout/multiview-window', () => multiviewWindowMocks);

function makeProject(frameRate: number, studioMode = true): StreamProject {
  return {
    version: 1,
    output: { frameRate, width: 1920, height: 1080 } as StreamProject['output'],
    studioMode,
    activeSceneId: 'preview',
    liveSceneId: 'program',
    hotkeys: {} as StreamProject['hotkeys'],
    sceneSwitchHotkeys: {},
    sourceVisibilityHotkeys: {},
    scenes: [],
  };
}

function setup(programFrameRate: number | null, studioMode = true, appName?: string) {
  const project = makeProject(60, studioMode);
  const previewCanvas = document.createElement('canvas');
  const programCanvas = document.createElement('canvas');
  const setActionError = vi.fn();
  const { result, rerender } = renderHook(
    ({ committedFrameRate }: { committedFrameRate: number | null }) => {
      const [multiviewWindowOpen, setMultiviewWindowOpen] = useState(false);
      return useMultiview({
        project,
        projectRef: { current: project },
        programSceneId: 'program',
        programFrameRate: committedFrameRate,
        previewOutputCanvasRef: { current: previewCanvas },
        programCanvasRef: { current: programCanvas },
        chooseScene: vi.fn(),
        transitionToScene: vi.fn(),
        setActionError,
        multiviewWindowOpen,
        setMultiviewWindowOpen,
        appName,
      });
    },
    { initialProps: { committedFrameRate: programFrameRate } },
  );
  return { result, rerender, previewCanvas, programCanvas, setActionError };
}

describe('useMultiview projector frame rates', () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => cleanup());

  it('uses the committed Program rate and draft Preview rate, including updated commits', () => {
    const { result, rerender, previewCanvas, programCanvas, setActionError } = setup(30);

    act(() => result.current.openProjector('program'));
    act(() => result.current.openProjector('preview'));

    expect(projectorWindowMocks.openCanvasProjector).toHaveBeenNthCalledWith(
      1, 'program', programCanvas, 30, expect.any(Object), setActionError, undefined, undefined,
    );
    expect(projectorWindowMocks.openCanvasProjector).toHaveBeenNthCalledWith(
      2, 'preview', previewCanvas, 60, expect.any(Object), setActionError, expect.any(Function), undefined,
    );

    rerender({ committedFrameRate: 60 });
    act(() => result.current.openProjector('program'));

    expect(projectorWindowMocks.openCanvasProjector).toHaveBeenNthCalledWith(
      3, 'program', programCanvas, 60, expect.any(Object), setActionError, undefined, undefined,
    );
  });

  it('does not open a Program projector without a committed Program rate', () => {
    const { result, setActionError } = setup(null);

    act(() => result.current.openProjector('program'));

    expect(projectorWindowMocks.openCanvasProjector).not.toHaveBeenCalled();
    expect(setActionError).toHaveBeenCalledWith('The program output is not ready.');
  });

  it('hands the hosting app name to the projector windows', () => {
    const { result, previewCanvas, setActionError } = setup(30, true, 'LumaCast');

    act(() => result.current.openProjector('preview'));

    expect(projectorWindowMocks.openCanvasProjector).toHaveBeenCalledWith(
      'preview', previewCanvas, 60, expect.any(Object), setActionError, expect.any(Function), 'LumaCast',
    );
  });

  it('mounts and sizes the Preview output for the projector until the feed closes', () => {
    const { result, previewCanvas } = setup(30);
    expect([previewCanvas.width, previewCanvas.height]).toEqual([300, 150]);

    act(() => result.current.openProjector('preview'));
    expect([previewCanvas.width, previewCanvas.height]).toEqual([1920, 1080]);
    expect(result.current.previewCaptureActive).toBe(true);

    const onFeedStateChange = projectorWindowMocks.openCanvasProjector.mock.calls[0]![5] as (active: boolean) => void;
    act(() => onFeedStateChange(true));
    expect(result.current.previewCaptureActive).toBe(true);
    act(() => onFeedStateChange(false));
    expect(result.current.previewCaptureActive).toBe(false);
  });

  it('releases the requested Preview output when opening the projector fails', () => {
    const { result } = setup(30);
    projectorWindowMocks.openCanvasProjector.mockReturnValueOnce(false);

    act(() => result.current.openProjector('preview'));

    expect(result.current.previewCaptureActive).toBe(false);
  });

  it('does not open a Preview projector outside Studio Mode', () => {
    const { result, setActionError } = setup(30, false);

    act(() => result.current.openProjector('preview'));

    expect(projectorWindowMocks.openCanvasProjector).not.toHaveBeenCalled();
    expect(result.current.previewCaptureActive).toBe(false);
    expect(setActionError).toHaveBeenCalledWith('The preview output is not ready.');
  });

  it('keeps the Preview output available while either the projector or Multiview needs it', () => {
    const { result, previewCanvas } = setup(30);

    act(() => result.current.openMultiview());

    expect(result.current.previewCaptureActive).toBe(true);
    const [source, handlers] = multiviewWindowMocks.openMultiviewWindow.mock.calls[0]!;
    expect(source.getCanvas('preview')).toBe(previewCanvas);
    act(() => result.current.openProjector('preview'));
    act(() => handlers.onClosed());
    expect(result.current.previewCaptureActive).toBe(true);
    const onFeedStateChange = projectorWindowMocks.openCanvasProjector.mock.calls[0]![5] as (active: boolean) => void;
    act(() => onFeedStateChange(false));
    expect(result.current.previewCaptureActive).toBe(false);
  });

  it('retains the Preview output for Multiview after the projector closes', () => {
    const { result } = setup(30);
    act(() => result.current.openMultiview());
    act(() => result.current.openProjector('preview'));
    const onFeedStateChange = projectorWindowMocks.openCanvasProjector.mock.calls[0]![5] as (active: boolean) => void;

    act(() => onFeedStateChange(false));
    expect(result.current.previewCaptureActive).toBe(true);
    act(() => result.current.closeMultiview());
    expect(result.current.previewCaptureActive).toBe(false);
  });
});
