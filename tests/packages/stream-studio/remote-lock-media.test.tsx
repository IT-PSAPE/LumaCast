// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { Toolbar } from '@lumacast/ui';
import type { StreamSource } from '@lumacast/stream-model';
import { MediaControls } from '../../../packages/stream-studio/src/source/media-controls';
import { SlideControls } from '../../../packages/stream-studio/src/source/slide-controls';
import { toRuntimeSource } from '../../../packages/stream-studio/src/source/source-runtime';

afterEach(cleanup);

const clip: StreamSource = { id: 'clip', name: 'Clip', kind: 'media', mediaKind: 'video', assetId: 'clip-file', visible: true, muted: false, volume: 1,
  transform: { x: 0, y: 0, width: 320, height: 180 } };

function transport(scope: 'program' | 'preview', programLocked?: boolean) {
  const runtime = toRuntimeSource(clip);
  const video = document.createElement('video');
  const play = vi.spyOn(video, 'play').mockResolvedValue(undefined);
  const pause = vi.spyOn(video, 'pause').mockImplementation(() => undefined);
  const startPreview = vi.fn();
  const preview = scope === 'preview';
  render(<Toolbar><MediaControls
    sources={[runtime]} programSourceIds={new Set(preview ? [] : [runtime.id])} previewSourceIds={new Set(preview ? [runtime.id] : [])}
    previewSources={preview ? [clip] : []} previewOriginSourceIds={new Set(preview ? [clip.id] : [])}
    elements={new Map([[runtime.id, video]])} playbackStates={{}} previewElements={new Map()} previewPlaybackStates={{}}
    onStartPreview={startPreview} onTogglePreview={vi.fn()} onRestartPreview={vi.fn()} onStopPreview={vi.fn()} onControlOnlineVideo={vi.fn()}
    resourceStatuses={{ [runtime.id]: { state: 'ready' } }} onError={vi.fn()} programLocked={programLocked}
    slides={{ sources: [], selected: null, onSelect: vi.fn() }} /></Toolbar>);
  pause.mockClear();
  const everything = () => {
    const group = screen.getByTestId('stage-media-transport');
    group.focus();
    fireEvent.keyDown(group, { key: ' ' });
    for (const button of screen.getAllByRole('button')) fireEvent.click(button);
  };
  return { play, pause, startPreview, everything };
}

it('keeps Program media out of reach while locked, by button and by Space', () => {
  const { play, pause, everything } = transport('program', true);
  everything();
  expect(play).not.toHaveBeenCalled();
  expect(pause).not.toHaveBeenCalled();
  cleanup();
  const open = transport('program');
  open.everything();
  expect(open.play).toHaveBeenCalled();
});

it('still lets this operator audition Preview', () => {
  const { startPreview, everything } = transport('preview', true);
  everything();
  expect(startPreview).toHaveBeenCalledWith('clip');
});

it('disables slide navigation while locked', () => {
  const slides = { ...clip, id: 'deck', name: 'Deck', kind: 'slideshow', slideshow: undefined, slides: [] } as unknown as StreamSource;
  const onNavigate = vi.fn();
  render(<Toolbar><SlideControls source={slides} disabled onNavigate={onNavigate} /></Toolbar>);
  for (const button of screen.getAllByRole('button')) { expect(button).toHaveProperty('disabled', true); fireEvent.click(button); }
  expect(onNavigate).not.toHaveBeenCalled();
});
