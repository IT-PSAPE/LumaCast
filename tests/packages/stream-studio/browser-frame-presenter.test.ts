// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { BrowserFramePresenter } from '../../../packages/stream-studio/src/features/capture/browser-frame-presenter';

function fixture() {
  const decodes: Array<{ resolve: () => void; reject: () => void }> = [];
  const images: HTMLImageElement[] = [];
  const createUrl = vi.fn().mockImplementationOnce(() => 'blob:1').mockImplementationOnce(() => 'blob:2')
    .mockImplementationOnce(() => 'blob:3').mockReturnValue('blob:later');
  const revokeUrl = vi.fn();
  vi.stubGlobal('URL', Object.assign(class extends URL {}, { createObjectURL: createUrl, revokeObjectURL: revokeUrl }));
  vi.stubGlobal('Image', class {
    constructor() {
      const image = document.createElement('img');
      Object.defineProperties(image, {
        naturalWidth: { value: 320 }, naturalHeight: { value: 180 },
        decode: { value: () => new Promise<void>((resolve, reject) => decodes.push({ resolve, reject })) },
      });
      images.push(image);
      return image;
    }
  });
  const initial = document.createElement('img');
  const publish = vi.fn<(image: HTMLImageElement) => void>(), status = vi.fn(), acknowledge = vi.fn();
  let token = 'first';
  const presenter = new BrowserFramePresenter(initial, publish, status, acknowledge, (candidate) => candidate === token);
  const frame = (sequence: number, sessionToken = token) => ({ frame: new ArrayBuffer(4), sequence, sessionToken });
  const setToken = (next: string) => { token = next; };
  return { presenter, initial, publish, status, acknowledge, decodes, images, revokeUrl, frame, setToken };
}

async function settle() {
  for (let index = 0; index < 6; index += 1) await Promise.resolve();
}

afterEach(() => vi.unstubAllGlobals());

it('keeps the last decoded frame visible and replaces queued frames with the newest', async () => {
  const f = fixture();
  f.presenter.accept(f.frame(1));
  f.presenter.accept(f.frame(2));
  f.presenter.accept(f.frame(3));
  expect(f.presenter.image).toBe(f.initial);
  expect(f.images).toHaveLength(1);
  expect(f.acknowledge).toHaveBeenCalledWith(2);
  f.decodes[0].resolve();
  await settle();
  expect(f.presenter.image).toBe(f.images[0]);
  expect(f.publish).toHaveBeenCalledWith(f.images[0]);
  expect(f.status).toHaveBeenCalledOnce();
  expect(f.images).toHaveLength(2);
  expect(f.revokeUrl).not.toHaveBeenCalled();
  f.decodes[1].resolve();
  await settle();
  expect(f.presenter.image).toBe(f.images[1]);
  expect(f.revokeUrl).toHaveBeenCalledWith('blob:1');
  expect(f.acknowledge.mock.calls.flat()).toEqual([2, 1, 3]);
  f.presenter.dispose();
  expect(f.revokeUrl).toHaveBeenCalledWith('blob:2');
});

it('retains a good frame on decode failure and releases cancelled work exactly once', async () => {
  const f = fixture();
  f.presenter.accept(f.frame(1));
  f.decodes[0].resolve();
  await settle();
  f.presenter.accept(f.frame(2));
  f.decodes[1].reject();
  await settle();
  expect(f.presenter.image).toBe(f.images[0]);
  expect(f.status.mock.calls).toEqual([[true]]);
  f.presenter.accept(f.frame(3));
  f.presenter.accept(f.frame(4));
  f.presenter.dispose();
  f.decodes[2].resolve();
  await settle();
  expect(f.publish).toHaveBeenCalledTimes(1);
  expect(f.acknowledge.mock.calls.flat().sort()).toEqual([1, 2, 3, 4]);
});

it('can receive new frames after a workspace reset without publishing stale decodes', async () => {
  const f = fixture();
  f.presenter.accept(f.frame(1));
  f.presenter.reset();
  f.presenter.accept(f.frame(2));
  f.decodes[0].resolve();
  f.decodes[1].resolve();
  await settle();
  expect(f.presenter.image).toBe(f.images[1]);
  expect(f.publish.mock.calls.map(([image]) => image)).toEqual([f.initial, f.images[1]]);
  expect(f.acknowledge.mock.calls.flat()).toEqual([1, 2]);
  f.presenter.dispose();
});

it('rejects late IPC and stale decodes while preserving the first frame of the replacement session', async () => {
  const f = fixture();
  f.presenter.accept(f.frame(1));
  f.setToken('second');
  f.presenter.reset();
  f.presenter.accept(f.frame(2, 'first'));
  f.presenter.accept(f.frame(3));
  f.decodes[0].resolve();
  f.decodes[1].resolve();
  await settle();
  expect(f.publish.mock.calls.map(([image]) => image)).toEqual([f.initial, f.images[1]]);
  expect(f.acknowledge.mock.calls.flat().sort()).toEqual([1, 2, 3]);
  f.presenter.dispose();
});

it('rechecks the session after decode even without a presenter reset', async () => {
  const f = fixture();
  f.presenter.accept(f.frame(1));
  f.setToken('second');
  f.presenter.accept(f.frame(2));
  f.decodes[0].resolve();
  await settle();
  expect(f.publish).not.toHaveBeenCalled();
  expect(f.revokeUrl).toHaveBeenCalledWith('blob:1');
  f.decodes[1].resolve();
  await settle();
  expect(f.publish).toHaveBeenCalledWith(f.images[1]);
  f.presenter.dispose();
});
