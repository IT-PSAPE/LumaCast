// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type * as Canvas from '@lumacast/canvas';

interface FakeImage { naturalWidth: number; naturalHeight: number; finish: (loads: boolean) => void }

const MB = 1024 * 1024;
let requested: { src: string; image: FakeImage }[] = [];
let canvas: typeof Canvas;

beforeEach(async () => {
  requested = [];
  vi.stubGlobal('Image', class extends EventTarget {
    naturalWidth = 0;
    naturalHeight = 0;
    complete = false;
    finish: (loads: boolean) => void = () => undefined;
    #src = '';
    get src() { return this.#src; }
    set src(next: string) { this.#src = next; requested.push({ src: next, image: this }); }
    removeAttribute() { this.#src = ''; }
    decode() {
      return new Promise<void>((resolve, reject) => { this.finish = (loads) => { if (loads) resolve(); else reject(new Error('broken')); }; });
    }
  });
  // Each test gets an empty image cache.
  vi.resetModules();
  canvas = await import('@lumacast/canvas');
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const requests = () => requested.map(({ src }) => src);
/** Finishes the latest request for this picture. The size is what it takes decoded. */
async function finish(src: string, { bytes = MB, loads = true } = {}) {
  const image = requested.filter((request) => request.src === src).at(-1)?.image;
  if (!image) throw new Error(`${src} was not requested`);
  image.naturalWidth = bytes / 4;
  image.naturalHeight = 1;
  await act(async () => { image.finish(loads); });
}
const isReady = (src: string) => canvas.peekImageEntry(src)?.status === 'loaded';

it('loads standby pictures in order, one at a time, and only while nothing else is loading', async () => {
  const slide = canvas.warmImage('slide', { tier: 'T1' });
  const view = renderHook(({ sources }) => canvas.useImageStandby(sources), { initialProps: { sources: ['a', 'b', 'c'] } });
  expect(requests()).toEqual(['slide']);
  await finish('slide');
  expect(requests()).toEqual(['slide', 'a']);
  view.rerender({ sources: ['c', 'a'] });
  await finish('a');
  expect(requests()).toEqual(['slide', 'a', 'c']);
  await finish('c', { loads: false });
  expect([isReady('a'), canvas.peekImageEntry('b')]).toEqual([true, null]);
  view.unmount();
  expect(canvas.peekImageEntry('a')).toBeNull();
  slide.release();
});

it('gives up standby pictures before any a slide needs', async () => {
  const later = canvas.warmImage('later', { tier: 'T2' });
  await finish('later', { bytes: 40 * MB });
  renderHook(() => canvas.useImageStandby(['standby']));
  await finish('standby', { bytes: 40 * MB });
  const next = canvas.warmImage('next', { tier: 'T1' });
  await finish('next', { bytes: 40 * MB });
  expect(['later', 'standby', 'next'].map(isReady)).toEqual([true, false, true]);
  expect(canvas.getImageCacheStats().evictableEstimatedBytes).toBeLessThanOrEqual(canvas.IMAGE_CACHE_MAX_BYTES);
  // It is not loaded again for a slide to push it out once more.
  expect(requests().filter((src) => src === 'standby')).toHaveLength(1);
  later.release();
  next.release();
});

it('settles once every picture has loaded or failed', async () => {
  const onSettled = vi.fn();
  expect(canvas.areImagesSettled([])).toBe(true);
  expect(canvas.areImagesSettled(['a', 'gone'])).toBe(false);
  const release = canvas.whenImagesSettle(['a', 'gone'], onSettled);
  await finish('a');
  expect([canvas.areImagesSettled(['a', 'gone']), onSettled.mock.calls.length]).toEqual([false, 0]);
  await finish('gone', { loads: false });
  expect([canvas.areImagesSettled(['a', 'gone']), onSettled.mock.calls.length]).toEqual([true, 1]);
  release();

  const cancelled = vi.fn();
  canvas.whenImagesSettle(['late'], cancelled)();
  await finish('late').catch(() => undefined);
  expect(cancelled).not.toHaveBeenCalled();
});

it('keeps the previous picture up until its replacement is ready, only where asked', async () => {
  const shownBy = (keepsPrevious: boolean) => renderHook(({ src }) => canvas.useKImage(src, { keepsPrevious }), { initialProps: { src: 'old' as string | null } });
  const overlay = shownBy(true);
  const slide = shownBy(false);
  await finish('old');
  const old = canvas.peekImageEntry('old')?.image;
  for (const view of [overlay, slide]) view.rerender({ src: 'new' });
  slide.unmount();
  expect(overlay.result.current).toEqual({ status: 'loaded', resource: old });
  // Nothing else holds it, and it must not be emptied while it is on screen.
  expect(old?.src).toBe('old');
  await finish('new');
  expect(overlay.result.current).toEqual({ status: 'loaded', resource: canvas.peekImageEntry('new')?.image });
  overlay.rerender({ src: 'missing' });
  await finish('missing', { loads: false });
  expect(overlay.result.current).toEqual({ status: 'broken' });
  overlay.rerender({ src: null });
  expect(overlay.result.current).toEqual({ status: 'empty' });
});

it('reads a picture that failed again once nothing shows it, and not while something does', async () => {
  const shown = canvas.retainImage('late');
  await finish('late', { loads: false });
  expect(canvas.peekImageEntry('late')?.status).toBe('error');
  const second = canvas.retainImage('late');
  expect(second.entry).toBe(shown.entry);
  expect(requests()).toEqual(['late']);
  shown.release();
  second.release();
  const again = canvas.retainImage('late');
  expect(requests()).toEqual(['late', 'late']);
  await finish('late');
  expect(again.entry.status).toBe('loaded');
  again.release();
  // One that loaded is still taken from memory.
  canvas.retainImage('late').release();
  expect(requests()).toEqual(['late', 'late']);
  expect(canvas.getImageCacheStats()).toMatchObject({ entryCount: 1, errorCount: 0, loadedCount: 1, retainedCount: 0 });
});
