import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ProgramControls } from '../../../../apps/stream/renderer/application/program-controls';
import type { RuntimeSource } from '../../../../apps/stream/renderer/source/source-runtime';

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
  const onTransition = vi.fn();
  render(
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
        programSourceIds: new Set([video.id]),
        previewSourceIds: new Set(),
        elements: new Map([[video.id, document.createElement('video') as HTMLMediaElement]]),
        playbackStates: { [video.id]: { paused: true, ended: false } },
        resourceStatuses: { [video.id]: { state: 'ready' } },
        onError: vi.fn(),
      }}
      slides={{
        sources: [{
          id: 'slides', name: 'Slides', kind: 'slideshow',
          visible: true, muted: false, volume: 1, transform: video.transform,
        }],
        selected: null,
        onSelect: vi.fn(),
      }}
    />,
  );
  return { onTransition };
}

describe('ProgramControls toolbar keyboard behavior', () => {
  it('keeps selectors and color fields independently reachable while action buttons rove', async () => {
    const { onTransition } = renderControls();
    const sceneTransition = screen.getByRole('combobox', { name: 'Scene transition' });
    const mediaSource = screen.getByRole('combobox', { name: 'Media source' });
    const slideSource = screen.getByRole('combobox', { name: 'Slide source' });
    const transitionColor = screen.getByRole('button', { name: /^Transition color/ });
    const transitionAction = screen.getByRole('button', { name: 'Transition scene' });
    const playAction = screen.getByRole('button', { name: 'Play media' });
    expect(sceneTransition.tabIndex).toBe(0);
    expect(mediaSource.tabIndex).toBe(0);
    expect(slideSource.tabIndex).toBe(0);
    expect(transitionColor.tabIndex).toBe(0);
    expect(screen.getByRole('spinbutton', { name: 'Transition duration in milliseconds' }).tabIndex).toBe(0);
    expect(transitionAction.tabIndex).toBe(0);
    expect(playAction.tabIndex).toBe(-1);
    expect(transitionAction).toHaveAttribute('title', 'Transition scene');

    for (const independentControl of [sceneTransition, mediaSource, transitionColor, slideSource]) {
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

  it('keeps number-field arrow stepping native to the focused field', () => {
    renderControls();
    const duration = screen.getByRole('spinbutton', { name: 'Transition duration in milliseconds' });
    duration.focus();

    fireEvent.keyDown(duration, { key: 'ArrowRight', code: 'ArrowRight' });

    expect(duration).toHaveFocus();
    expect(screen.getByRole('button', { name: 'Transition scene' })).not.toHaveFocus();
  });
});
