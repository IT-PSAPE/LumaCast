import { expect, it, vi } from 'vitest';
import { MediaChunkQueue } from '../../../packages/stream-studio/src/output/media-chunk-queue';

function chunk(size: number): Blob { return { size } as Blob; }

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

it('writes each chunk in order and drains through the final chunk', async () => {
  const queue = new MediaChunkQueue();
  const gate = deferred();
  const first = chunk(1), last = chunk(2);
  const written: Blob[] = [];
  const fail = vi.fn();
  const write = async (value: Blob) => {
    written.push(value);
    if (value === first) await gate.promise;
  };
  expect(queue.enqueue(first, write, fail)).toBe(true);
  expect(queue.enqueue(last, write, fail)).toBe(true);
  await Promise.resolve();
  expect(written).toEqual([first]);
  gate.resolve();
  await queue.drain();
  expect(written).toEqual([first, last]);
  expect(fail).not.toHaveBeenCalled();
});

it('stops accepting chunks when a stalled consumer reaches the queue limit', async () => {
  const queue = new MediaChunkQueue();
  const gate = deferred();
  const write = vi.fn(async () => gate.promise);
  const fail = vi.fn();
  for (let index = 0; index < 16; index += 1) expect(queue.enqueue(chunk(1), write, fail)).toBe(true);
  expect(queue.enqueue(chunk(1), write, fail)).toBe(false);
  expect(queue.enqueue(chunk(1), write, fail)).toBe(false);
  expect(fail).toHaveBeenCalledOnce();
  gate.resolve();
  await queue.drain();
  expect(write).toHaveBeenCalledTimes(16);
});

it('enforces per-chunk and total byte limits before converting blobs', async () => {
  const tooLarge = new MediaChunkQueue();
  const fail = vi.fn();
  const write = vi.fn(async () => undefined);
  expect(tooLarge.enqueue(chunk(16 * 1024 * 1024 + 1), write, fail)).toBe(false);
  const full = new MediaChunkQueue();
  const gate = deferred();
  const blocked = async () => gate.promise;
  expect(full.enqueue(chunk(16 * 1024 * 1024), blocked, fail)).toBe(true);
  expect(full.enqueue(chunk(16 * 1024 * 1024), blocked, fail)).toBe(true);
  expect(full.enqueue(chunk(1), blocked, fail)).toBe(false);
  expect(fail).toHaveBeenCalledTimes(2);
  gate.resolve();
  await full.drain();
  expect(write).not.toHaveBeenCalled();
});

it('does not write later chunks after a write fails', async () => {
  const queue = new MediaChunkQueue();
  const error = new Error('disk failed');
  const write = vi.fn(async () => { throw error; });
  const fail = vi.fn();
  const settled = vi.fn();
  queue.enqueue(chunk(1), write, fail, settled);
  queue.enqueue(chunk(1), write, fail, settled);
  await queue.drain();
  expect(write).toHaveBeenCalledOnce();
  expect(fail).toHaveBeenCalledExactlyOnceWith(error);
  expect(settled).toHaveBeenCalledTimes(2);
});

it('lets independent recording tracks make progress while another track is blocked', async () => {
  const video = new MediaChunkQueue();
  const audio = new MediaChunkQueue();
  const gate = deferred();
  const audioWrite = vi.fn(async () => undefined);
  video.enqueue(chunk(1), async () => gate.promise, vi.fn());
  audio.enqueue(chunk(1), audioWrite, vi.fn());
  await audio.drain();
  expect(audioWrite).toHaveBeenCalledOnce();
  gate.resolve();
  await video.drain();
});
