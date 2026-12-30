// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createDefaultProject } from '@lumacast/stream-model';
import { RuntimeVideoBank } from '../../../packages/stream-studio/src/canvas/runtime-video-bank';
import { createSource } from '../../../packages/stream-studio/src/shared/source-factory';
import { toRuntimeSource } from '../../../packages/stream-studio/src/source/source-runtime';

const { output } = createDefaultProject('darwin');
let paused = true;

beforeEach(() => {
  paused = true;
  const { prototype } = HTMLMediaElement;
  vi.spyOn(prototype, 'paused', 'get').mockImplementation(() => paused);
  vi.spyOn(prototype, 'play').mockImplementation(function (this: HTMLMediaElement) {
    if (paused) this.dispatchEvent(new Event('play'));
    paused = false;
    return Promise.resolve();
  });
  vi.spyOn(prototype, 'pause').mockImplementation(() => { paused = true; });
  vi.spyOn(prototype, 'load').mockImplementation(function (this: HTMLMediaElement) {
    paused = true;
    // Loading again clears the error, as in a browser.
    Object.defineProperty(this, 'error', { configurable: true, value: null });
  });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

function open(mediaKind: 'video' | 'audio') {
  const source = toRuntimeSource({ ...createSource('media', output, 'Clip'), mediaKind, assetId: 'clip', loop: false });
  const mediaElements = new Map<string, HTMLMediaElement>();
  const onSourceStatus = vi.fn();
  render(<RuntimeVideoBank sources={[source]} runtimes={new Map()} elements={new Map()} mediaElements={mediaElements} images={new Map()}
    activeSourceIds={new Set([source.id])} programSourceIds={new Set([source.id])} playbackSourceIds={new Set([source.id])}
    onMediaElement={() => Promise.resolve()} onMediaPlaybackState={() => undefined} onBrowserElement={() => () => undefined} onSourceStatus={onSourceStatus} />);
  const element = mediaElements.get(source.id)!;
  Object.defineProperty(element, 'duration', { configurable: true, value: 60 });
  const fail = (code: number, time: number) => act(() => {
    Object.defineProperty(element, 'error', { configurable: true, value: { code } });
    element.currentTime = time;
    // Chromium pauses it before it reports the error, and says nothing of that.
    paused = true;
    element.dispatchEvent(new Event('error'));
  });
  return { element, fail, status: () => onSourceStatus.mock.lastCall![1] as { state: string } };
}

it.each(['video', 'audio'] as const)('plays an imported %s on past a damaged spot instead of calling it unavailable', async (kind) => {
  const { element, fail, status } = open(kind);
  await act(async () => { element.dispatchEvent(new Event('loadeddata')); });
  expect(paused).toBe(false);
  fail(3, 20);
  expect(element.currentTime).toBe(20);
  fail(3, 20);
  expect(element.currentTime).toBe(21);
  expect(paused).toBe(false);
  expect(status().state).toBe('starting');
});

it('stays ended when the end of a file cannot be read', async () => {
  const { element, fail } = open('video');
  await act(async () => { element.dispatchEvent(new Event('loadeddata')); });
  Object.defineProperty(element, 'duration', { configurable: true, value: 20 });
  fail(3, 19.5);
  fail(3, 19.5);
  expect(element.currentTime).toBe(17.5);
  act(() => { element.dispatchEvent(new Event('seeking')); element.dispatchEvent(new Event('seeked')); });
  expect(element.dataset.runtimeMediaEnded).toBe('true');
  expect(paused).toBe(true);
});

it('says that a file it cannot open is unavailable', () => {
  const { fail, status } = open('video');
  fail(4, 0);
  expect(status().state).toBe('unavailable');
});
