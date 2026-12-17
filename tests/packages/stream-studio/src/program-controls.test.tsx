import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { ProgramControls } from '../../../../packages/stream-studio/src/application/program-controls';
import type { RuntimeSource } from '../../../../packages/stream-studio/src/source/source-runtime';
import { WorkbenchProvider, type WorkbenchContextValue } from '../../../../packages/stream-studio/src/application/workbench-context';
import { getSourceRuntimeId } from '../../../../packages/stream-studio/src/source/source-runtime';
import type { StreamSource } from '@lumacast/stream-model';

afterEach(cleanup);

function renderControls() {
  const video: RuntimeSource = {
    id: 'video-runtime',
    originSourceId: 'video',
    name: 'Video',
    kind: 'media',
    mediaKind: 'video',
    visible: true,
    muted: false,
    volume: 1,
    transform: { x: 0, y: 0, width: 640, height: 360 },
  };
  const slideSource: StreamSource = {
    id: 'slides', name: 'PPTX deck', kind: 'presentation', presentationSlides: [
      { assetId: 'page-1', assetExtension: 'png', name: 'Slide 1' },
      { assetId: 'page-2', assetExtension: 'png', name: 'Slide 2' },
    ],
    visible: true, muted: false, volume: 1, transform: video.transform,
  };
  const runtime = {
    visibleEditorSources: [],
    previewOriginSourceIds: new Set<string>(),
    editorPreviewMediaElements: new Map<string, HTMLMediaElement>(),
    editorPreviewMediaPlaybackStates: {},
  };
  const actions = {
    startPreviewPlayback: vi.fn(),
    togglePreviewPlayback: vi.fn(),
    restartPreviewPlayback: vi.fn(),
    stopPreviewPlayback: vi.fn(),
  };
  const videoElement = document.createElement('video') as HTMLMediaElement;
  Object.defineProperties(videoElement, {
    currentTime: { configurable: true, value: 12 },
    duration: { configurable: true, value: 125 },
  });
  const onTransition = vi.fn();
  render(
    <WorkbenchProvider value={{ runtime, actions } as unknown as WorkbenchContextValue}>
      <ProgramControls
        studioMode
        transition={{
          type: 'FadeToColor',
          setType: vi.fn(),
          color: '#000000',
          setColor: vi.fn(),
          ms: 300,
          setMs: vi.fn(),
          canTransition: true,
          onTransition,
        }}
        media={{
          sources: [video],
          programSourceIds: new Set([video.id, getSourceRuntimeId(slideSource)]),
          previewSourceIds: new Set(),
          elements: new Map([[video.id, videoElement]]),
          playbackStates: { [video.id]: { paused: true, ended: false } },
          resourceStatuses: { [video.id]: { state: 'ready' } },
          onError: vi.fn(),
        }}
        slides={{
          sources: [slideSource],
          selected: slideSource,
          onSelect: vi.fn(),
        }}
      />
    </WorkbenchProvider>,
  );
  return { onTransition };
}

describe('ProgramControls toolbar keyboard behavior', () => {
  it('keeps selectors and color fields independently reachable while action buttons rove', async () => {
    const { onTransition } = renderControls();
    const sceneTransition = screen.getByRole('combobox', { name: 'Scene transition' });
    const stageSource = screen.getByRole('combobox', { name: 'Stage source' });
    const transitionColor = screen.getByRole('button', { name: /^Transition color/ });
    const transitionAction = screen.getByRole('button', { name: 'Transition scene' });
    const playAction = screen.getByRole('button', { name: 'Play media' });
    expect(sceneTransition.tabIndex).toBe(0);
    expect(stageSource.tabIndex).toBe(0);
    expect(screen.getAllByRole('combobox')).toHaveLength(2);
    expect(transitionColor.tabIndex).toBe(0);
    expect(screen.getByRole('spinbutton', { name: 'Transition duration in milliseconds' }).tabIndex).toBe(0);
    expect(transitionAction.tabIndex).toBe(0);
    expect(playAction.tabIndex).toBe(-1);
    expect(screen.getByRole('timer', { name: 'Program video 0:12 of 2:05' })).toBeInTheDocument();
    expect(transitionAction).toHaveAttribute('title', 'Transition scene');
    expect(screen.getByTestId('stage-toolbar')).toBeInTheDocument();

    for (const independentControl of [sceneTransition, stageSource, transitionColor]) {
      independentControl.focus();
      expect(independentControl).toHaveFocus();
      fireEvent.keyDown(independentControl, { key: 'ArrowRight', code: 'ArrowRight' });
      await act(async () => {});
      expect(independentControl).toHaveFocus();
    }

    transitionAction.focus();
    fireEvent.keyDown(transitionAction, { key: 'ArrowRight', code: 'ArrowRight' });
    await act(async () => {});
    expect(playAction).toHaveFocus();
    fireEvent.click(transitionAction);
    expect(onTransition).toHaveBeenCalledOnce();
  });

  it('uses one source picker with an icon and accessible scope for media and slides', async () => {
    renderControls();
    const stageSource = screen.getByRole('combobox', { name: 'Stage source' });
    await act(async () => { fireEvent.click(stageSource); });

    const videoOption = screen.getByRole('option', { name: 'Video, Video, Program' });
    const slideOption = screen.getByRole('option', { name: 'PPTX deck, Presentation, Program' });
    expect(within(videoOption).getByRole('img', { name: 'Program' })).toBeInTheDocument();
    expect(within(slideOption).getByRole('img', { name: 'Program' })).toBeInTheDocument();
    expect(videoOption.querySelector('svg')).not.toBeNull();
    expect(slideOption.querySelector('svg')).not.toBeNull();
  });

  it('keeps number-field arrow stepping native to the focused field', () => {
    renderControls();
    const duration = screen.getByRole('spinbutton', { name: 'Transition duration in milliseconds' });
    duration.focus();

    fireEvent.keyDown(duration, { key: 'ArrowRight', code: 'ArrowRight' });

    expect(duration).toHaveFocus();
    expect(screen.getByRole('button', { name: 'Transition scene' })).not.toHaveFocus();
  });
});
