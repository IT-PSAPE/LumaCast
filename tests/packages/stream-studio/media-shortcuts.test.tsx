// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { Toolbar } from '@lumacast/ui';
import type { StreamSource } from '@lumacast/stream-model';
import { MediaControls } from '../../../packages/stream-studio/src/source/media-controls';
import { toRuntimeSource } from '../../../packages/stream-studio/src/source/source-runtime';
import { BrowserInteractionOverlay } from '../../../packages/stream-studio/src/canvas/browser-interaction';

afterEach(cleanup);

it('exits browser interaction only on plain Escape and forwards both halves of modified Escape', () => {
  const onExit = vi.fn();
  const send = vi.fn().mockResolvedValue(undefined);
  const source: StreamSource = { id: 'web', name: 'Web', kind: 'browser', visible: true, muted: false, volume: 1,
    transform: { x: 0, y: 0, width: 320, height: 180 } };
  render(<BrowserInteractionOverlay
    scene={{ id: 'scene', name: 'Scene', sources: [source] }}
    output={{ width: 320, height: 180, baseWidth: 320, baseHeight: 180 }}
    selectedSourceId="web"
    imageElements={new Map([['web', { naturalWidth: 320, naturalHeight: 180 }]])}
    sendBrowserSourceInput={send} onExit={onExit}
  />);
  const region = screen.getByRole('application');
  const escape = { key: 'Escape', code: 'Escape' };
  fireEvent.keyDown(region, { ...escape, shiftKey: true });
  fireEvent.keyUp(region, escape);
  expect(send).toHaveBeenNthCalledWith(1, 'web', expect.objectContaining({ action: 'down', key: 'Escape', modifiers: 8 }));
  expect(send).toHaveBeenNthCalledWith(2, 'web', expect.objectContaining({ action: 'up', key: 'Escape' }));
  fireEvent.keyDown(region, { ...escape, repeat: true });
  fireEvent.keyDown(region, { ...escape, isComposing: true });
  fireEvent.keyUp(region, escape);
  expect(onExit).not.toHaveBeenCalled();
  fireEvent.keyDown(region, escape);
  expect(onExit).toHaveBeenCalledOnce();
});

function mediaFixture() {
  const source: StreamSource = { id: 'clip', name: 'Clip', kind: 'media', mediaKind: 'video', assetId: 'clip-file',
    visible: true, muted: false, volume: 1, transform: { x: 0, y: 0, width: 320, height: 180 } };
  const runtime = toRuntimeSource(source);
  const video = document.createElement('video');
  vi.spyOn(video, 'pause').mockImplementation(() => undefined);
  const play = vi.spyOn(video, 'play').mockResolvedValue(undefined);
  const start = vi.fn();
  const toggle = vi.fn();
  function controls(scope: 'program' | 'preview', ready = true, auditioning = false) {
    const preview = scope === 'preview';
    return (
      <Toolbar>
        <MediaControls
          sources={[runtime]}
          programSourceIds={new Set(preview ? [] : [runtime.id])}
          previewSourceIds={new Set(preview ? [runtime.id] : [])}
          previewSources={preview ? [source] : []}
          previewOriginSourceIds={new Set(preview ? [source.id] : [])}
          elements={new Map([[runtime.id, video]])}
          playbackStates={{}}
          previewElements={auditioning ? new Map([[source.id, video]]) : new Map()}
          previewPlaybackStates={{ [source.id]: { ready, paused: false, ended: false } }}
          onStartPreview={start} onTogglePreview={toggle} onRestartPreview={vi.fn()} onStopPreview={vi.fn()} onControlOnlineVideo={vi.fn()}
          resourceStatuses={{ [runtime.id]: { state: ready ? 'ready' : 'starting' } }}
          onError={vi.fn()} slides={{ sources: [], selected: null, onSelect: vi.fn() }}
        />
      </Toolbar>
    );
  }
  return { controls, start, play, toggle };
}

it('requires plain Space on the transport itself and a ready Program target', () => {
  const { controls, play } = mediaFixture();
  const view = render(controls('program', false));
  const transport = screen.getByTestId('stage-media-transport');
  const space = (options: KeyboardEventInit = {}) => fireEvent.keyDown(transport, { key: ' ', ...options });
  transport.focus();
  space();
  view.rerender(controls('program'));
  space({ metaKey: true });
  space({ altKey: true });
  space({ ctrlKey: true });
  space({ shiftKey: true });
  space({ repeat: true });
  space({ isComposing: true });
  const stop = screen.getByRole('button', { name: 'Stop media' });
  expect(fireEvent.keyDown(stop, { key: ' ', shiftKey: true })).toBe(false);
  fireEvent.keyDown(stop, { key: ' ' });
  expect(play).not.toHaveBeenCalled();
  space();
  expect(play).toHaveBeenCalledOnce();
});

it('never carries Space from silent Preview to a Program fallback', () => {
  const { controls, play, start, toggle } = mediaFixture();
  const view = render(controls('preview'));
  const preview = screen.getByTestId('stage-media-transport');
  preview.focus();
  fireEvent.keyDown(preview, { key: ' ' });
  expect(start).toHaveBeenCalledWith('clip');
  view.rerender(controls('preview', false, true));
  fireEvent.keyDown(preview, { key: ' ' });
  expect(toggle).not.toHaveBeenCalled();
  view.rerender(controls('preview', true, true));
  fireEvent.keyDown(preview, { key: ' ' });
  expect(toggle).toHaveBeenCalledWith('clip');
  view.rerender(controls('program'));
  const program = screen.getByTestId('stage-media-transport');
  expect(program.dataset.shortcutId).not.toEqual(preview.dataset.shortcutId);
  expect(preview.isConnected).toBe(false);
  expect(document.activeElement).not.toBe(program);
  fireEvent.keyDown(program, { key: ' ' });
  expect(play).not.toHaveBeenCalled();
  program.focus();
  fireEvent.keyDown(program, { key: ' ' });
  expect(play).toHaveBeenCalledOnce();
});
