// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MediaAsset } from '@lumacast/composition';
import { useMediaDerivative } from '../../../apps/cast/renderer/hooks/use-media-derivative';

const api = vi.hoisted(() => ({
  ensureMediaDerivative: vi.fn(),
  uploadMediaDerivativeFallback: vi.fn(),
  applyPatchLocally: vi.fn(),
}));
vi.mock('@renderer/runtime/cast-gateway', () => ({ castApi: api }));
vi.mock('../../../apps/cast/renderer/contexts/app-context', () => ({
  useCast: () => ({ applyPatchLocally: api.applyPatchLocally }),
}));

const asset = (id: string, type: MediaAsset['type'] = 'image', extra: Partial<MediaAsset> = {}): MediaAsset => ({
  id, type, name: id, src: `media:${id}`, width: null, height: null, duration: null,
  codec: null, order: 0, createdAt: '1', updatedAt: '1', ...extra,
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

type ImageStub = { src: string; naturalWidth: number; naturalHeight: number; onload: (() => void) | null; onerror: (() => void) | null };
let images: ImageStub[];
let videos: HTMLVideoElement[];
let canvasAvailable: boolean;
let blobAvailable: boolean;
const drawImage = vi.fn();

beforeEach(() => {
  vi.resetAllMocks();
  api.applyPatchLocally.mockResolvedValue(undefined);
  images = [];
  videos = [];
  canvasAvailable = true;
  blobAvailable = true;
  vi.stubGlobal('Image', class implements ImageStub {
    src = '';
    naturalWidth = 1920;
    naturalHeight = 1080;
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    constructor() { images.push(this); }
  });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() =>
    canvasAvailable ? { drawImage } as unknown as CanvasRenderingContext2D : null);
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/png;base64,AQID');
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((callback) => {
    callback(blobAvailable ? { arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer } as Blob : null);
  });
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(function (this: HTMLMediaElement) {
    if (this.getAttribute('src')) {
      const video = this as HTMLVideoElement;
      Object.defineProperties(video, { videoWidth: { value: 640 }, videoHeight: { value: 360 } });
      videos.push(video);
    }
  });
});

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

async function loadImage(index: number) {
  await act(async () => { images[index].onload?.(); });
}

describe('media derivative previews', () => {
  it('defers invisible assets and shares a single ensure request among visible viewers', async () => {
    const pending = deferred<unknown>();
    api.ensureMediaDerivative.mockReturnValue(pending.promise);
    const original = asset('a');
    const updated = asset('a', 'image', { thumbnailSrc: 'thumb:a' });
    const patch = { upserts: { mediaAssets: [updated] } };
    const first = renderHook(({ visible }) => useMediaDerivative(original, visible), { initialProps: { visible: false } });
    expect(first.result.current.status).toBe('idle');
    expect(api.ensureMediaDerivative).not.toHaveBeenCalled();
    first.rerender({ visible: true });
    const second = renderHook(() => useMediaDerivative(original, true));
    expect(api.ensureMediaDerivative).toHaveBeenCalledTimes(1);
    first.unmount();
    await act(async () => { pending.resolve({ assetId: 'a', status: 'ready', patch }); });
    expect(second.result.current).toMatchObject({ asset: updated, displaySrc: 'thumb:a', status: 'ready' });
    expect(api.applyPatchLocally).toHaveBeenCalledWith(patch);
  });

  it('uploads a scaled image fallback and applies the returned patch', async () => {
    const original = asset('image');
    const updated = asset('image', 'image', { thumbnailSrc: 'thumb:image' });
    const patch = { upserts: { mediaAssets: [updated] } };
    api.ensureMediaDerivative.mockResolvedValue({
      assetId: 'image', status: 'needs-upload', generationToken: 'token', sourceFingerprint: 'fingerprint',
    });
    api.uploadMediaDerivativeFallback.mockResolvedValue({ assetId: 'image', status: 'ready', patch });
    const hook = renderHook(() => useMediaDerivative(original, true));
    await waitFor(() => expect(images).toHaveLength(1));
    expect(hook.result.current.status).toBe('uploading');
    expect(images[0].src).toBe(original.src);
    await loadImage(0);
    expect(drawImage).toHaveBeenCalledWith(images[0], 0, 0, 480, 270);
    expect(api.uploadMediaDerivativeFallback).toHaveBeenCalledWith('image', 'token', 'fingerprint', new Uint8Array([1, 2, 3]));
    expect(hook.result.current).toMatchObject({ asset: updated, displaySrc: 'thumb:image', status: 'ready' });
    expect(api.applyPatchLocally).toHaveBeenCalledWith(patch);
  });

  it('shows a local image after an ensure failure and never uploads it', async () => {
    api.ensureMediaDerivative.mockRejectedValue(new Error('unavailable'));
    const hook = renderHook(() => useMediaDerivative(asset('local-image'), true));
    await waitFor(() => expect(images).toHaveLength(1));
    await loadImage(0);
    expect(hook.result.current).toMatchObject({ status: 'error', displaySrc: 'data:image/png;base64,AQID' });
    expect(api.uploadMediaDerivativeFallback).not.toHaveBeenCalled();
  });

  it('reports image decode and encoding failures and allows new assets to recover', async () => {
    api.ensureMediaDerivative.mockResolvedValue({ status: 'failed' });
    const hook = renderHook(({ current }) => useMediaDerivative(current, true), { initialProps: { current: asset('broken') } });
    await waitFor(() => expect(images).toHaveLength(1));
    await act(async () => { images[0].onerror?.(); });
    expect(hook.result.current.status).toBe('error');
    blobAvailable = false;
    hook.rerender({ current: asset('unencodable') });
    await waitFor(() => expect(images).toHaveLength(2));
    await loadImage(1);
    expect(hook.result.current).toMatchObject({ status: 'error', displaySrc: null });
    canvasAvailable = false;
    hook.rerender({ current: asset('no-canvas') });
    await waitFor(() => expect(images).toHaveLength(3));
    await loadImage(2);
    expect(hook.result.current.status).toBe('error');
  });

  it('uploads a video poster through the same derivative pipeline', async () => {
    const original = asset('movie', 'video');
    const updated = asset('movie', 'video', { thumbnailSrc: 'thumb:movie' });
    api.ensureMediaDerivative.mockResolvedValue({
      status: 'needs-upload', generationToken: 'video-token', sourceFingerprint: 'video-fingerprint',
    });
    api.uploadMediaDerivativeFallback.mockResolvedValue({ status: 'ready', patch: { upserts: { mediaAssets: [updated] } } });
    const hook = renderHook(() => useMediaDerivative(original, true));
    await waitFor(() => expect(videos).toHaveLength(1));
    await act(async () => { videos[0].dispatchEvent(new Event('loadeddata')); });
    expect(api.uploadMediaDerivativeFallback).toHaveBeenCalledWith('movie', 'video-token', 'video-fingerprint', expect.any(Uint8Array));
    expect(hook.result.current).toMatchObject({ asset: updated, displaySrc: 'thumb:movie', status: 'ready' });
  });

  it('keeps a video poster locally when generation fails and never uploads without credentials', async () => {
    api.ensureMediaDerivative.mockResolvedValue({ status: 'failed' });
    const hook = renderHook(() => useMediaDerivative(asset('local-video', 'video'), true));
    await waitFor(() => expect(videos).toHaveLength(1));
    await act(async () => { videos[0].dispatchEvent(new Event('loadeddata')); });
    expect(hook.result.current).toMatchObject({ status: 'error', displaySrc: expect.stringMatching(/^data:image\/png/) });
    expect(api.uploadMediaDerivativeFallback).not.toHaveBeenCalled();
  });

  it('ignores a completed request after switching assets and handles missing or malformed results', async () => {
    const stale = deferred<unknown>();
    api.ensureMediaDerivative.mockReturnValueOnce(stale.promise)
      .mockResolvedValueOnce({ status: 'missing' })
      .mockResolvedValueOnce({ status: 'needs-upload' });
    const hook = renderHook(({ current }) => useMediaDerivative(current, true), { initialProps: { current: asset('old', 'audio') } });
    hook.rerender({ current: asset('missing', 'audio') });
    await waitFor(() => expect(hook.result.current.status).toBe('missing'));
    await act(async () => { stale.resolve({ status: 'ready', patch: { upserts: { mediaAssets: [asset('old')] } } }); });
    expect(hook.result.current.asset.id).toBe('missing');
    expect(api.applyPatchLocally).not.toHaveBeenCalled();
    hook.rerender({ current: asset('invalid', 'audio') });
    await waitFor(() => expect(hook.result.current.status).toBe('error'));
    expect(images).toHaveLength(0);
  });

  it('discards a late upload after the source changes', async () => {
    const upload = deferred<unknown>();
    api.ensureMediaDerivative.mockResolvedValueOnce({
      status: 'needs-upload', generationToken: 'token', sourceFingerprint: 'fp',
    }).mockResolvedValueOnce({ status: 'missing' });
    api.uploadMediaDerivativeFallback.mockReturnValue(upload.promise);
    const hook = renderHook(({ current }) => useMediaDerivative(current, true), { initialProps: { current: asset('before') } });
    await waitFor(() => expect(images).toHaveLength(1));
    await loadImage(0);
    hook.rerender({ current: asset('after', 'audio') });
    await waitFor(() => expect(hook.result.current.status).toBe('missing'));
    await act(async () => { upload.resolve({ status: 'ready', patch: { upserts: { mediaAssets: [asset('before')] } } }); });
    expect(hook.result.current.asset.id).toBe('after');
    expect(api.applyPatchLocally).not.toHaveBeenCalled();
  });

  it('handles a rejected fallback upload without discarding the local preview', async () => {
    api.ensureMediaDerivative.mockResolvedValue({ status: 'needs-upload', generationToken: 't', sourceFingerprint: 'f' });
    api.uploadMediaDerivativeFallback.mockRejectedValue(new Error('upload failed'));
    const hook = renderHook(() => useMediaDerivative(asset('upload-error'), true));
    await waitFor(() => expect(images).toHaveLength(1));
    await loadImage(0);
    expect(hook.result.current).toMatchObject({ status: 'error', displaySrc: 'data:image/png;base64,AQID' });
  });

  it('never decodes or uploads a new source with the previous source credentials', async () => {
    const nextEnsure = deferred<unknown>();
    api.ensureMediaDerivative.mockResolvedValueOnce({
      status: 'needs-upload', generationToken: 'old-token', sourceFingerprint: 'old-fingerprint',
    }).mockReturnValueOnce(nextEnsure.promise);
    api.uploadMediaDerivativeFallback.mockResolvedValue({ status: 'ready' });
    const hook = renderHook(({ current }) => useMediaDerivative(current, true), { initialProps: { current: asset('old-source') } });
    await waitFor(() => expect(images).toHaveLength(1));
    hook.rerender({ current: asset('new-source') });
    expect(images).toHaveLength(1);
    await loadImage(0);
    expect(api.uploadMediaDerivativeFallback).not.toHaveBeenCalled();
    await act(async () => { nextEnsure.resolve({ status: 'needs-upload', generationToken: 'new-token', sourceFingerprint: 'new-fingerprint' }); });
    expect(images).toHaveLength(2);
    expect(images[1].src).toBe('media:new-source');
    await loadImage(1);
    expect(api.uploadMediaDerivativeFallback).toHaveBeenCalledOnce();
    expect(api.uploadMediaDerivativeFallback).toHaveBeenCalledWith('new-source', 'new-token', 'new-fingerprint', new Uint8Array([1, 2, 3]));
    expect(hook.result.current.status).toBe('ready');
  });

  it('reports a failed video upload while keeping the local poster', async () => {
    api.ensureMediaDerivative.mockResolvedValue({ status: 'needs-upload', generationToken: 't', sourceFingerprint: 'f' });
    api.uploadMediaDerivativeFallback.mockRejectedValue(new Error('upload denied'));
    const hook = renderHook(() => useMediaDerivative(asset('video-upload-error', 'video'), true));
    await waitFor(() => expect(videos).toHaveLength(1));
    await act(async () => { videos[0].dispatchEvent(new Event('loadeddata')); });
    expect(hook.result.current).toMatchObject({ status: 'error', displaySrc: expect.stringMatching(/^data:image\/png/) });
  });

  it('does not apply a video upload result after the viewer becomes hidden', async () => {
    const upload = deferred<unknown>();
    api.ensureMediaDerivative.mockResolvedValue({ status: 'needs-upload', generationToken: 't', sourceFingerprint: 'f' });
    api.uploadMediaDerivativeFallback.mockReturnValue(upload.promise);
    const original = asset('hidden-video', 'video');
    const hook = renderHook(({ visible }) => useMediaDerivative(original, visible), { initialProps: { visible: true } });
    await waitFor(() => expect(videos).toHaveLength(1));
    await act(async () => { videos[0].dispatchEvent(new Event('loadeddata')); });
    expect(api.uploadMediaDerivativeFallback).toHaveBeenCalledOnce();
    hook.rerender({ visible: false });
    await act(async () => { upload.resolve({ status: 'ready', patch: { upserts: { mediaAssets: [original] } } }); });
    expect(api.applyPatchLocally).not.toHaveBeenCalled();
    expect(hook.result.current).toMatchObject({ status: 'idle', displaySrc: null });
  });

  it('retains the local image preview if the server rejects the fallback result', async () => {
    api.ensureMediaDerivative.mockResolvedValue({ status: 'needs-upload', generationToken: 't', sourceFingerprint: 'f' });
    api.uploadMediaDerivativeFallback.mockResolvedValue({ status: 'failed', patch: { upserts: { mediaAssets: [asset('other')] } } });
    const hook = renderHook(() => useMediaDerivative(asset('failed-result'), true));
    await waitFor(() => expect(images).toHaveLength(1));
    await loadImage(0);
    expect(hook.result.current).toMatchObject({ asset: { id: 'failed-result' }, status: 'error', displaySrc: 'data:image/png;base64,AQID' });
    expect(api.applyPatchLocally).toHaveBeenCalledOnce();
  });

  it('keeps an existing thumbnail and tolerates a rejected local patch', async () => {
    const original = asset('existing', 'image', { thumbnailSrc: 'thumb:existing' });
    api.ensureMediaDerivative.mockResolvedValue({ status: 'ready', patch: { upserts: { mediaAssets: [original] } } });
    api.applyPatchLocally.mockRejectedValue(new Error('patch failed'));
    const hook = renderHook(() => useMediaDerivative(original, true));
    await waitFor(() => expect(api.applyPatchLocally).toHaveBeenCalled());
    expect(hook.result.current).toMatchObject({ status: 'ready', displaySrc: 'thumb:existing' });
  });

  it('stops a hidden preview before uploading and resumes it when visible again', async () => {
    api.ensureMediaDerivative.mockResolvedValueOnce({ status: 'needs-upload', generationToken: 'old', sourceFingerprint: 'fp' })
      .mockResolvedValueOnce({ status: 'needs-upload', generationToken: 'new', sourceFingerprint: 'fp' });
    api.uploadMediaDerivativeFallback.mockResolvedValue({ status: 'ready' });
    const original = asset('visibility');
    const hook = renderHook(({ visible }) => useMediaDerivative(original, visible), { initialProps: { visible: true } });
    await waitFor(() => expect(images).toHaveLength(1));
    hook.rerender({ visible: false });
    expect(hook.result.current.status).toBe('idle');
    await loadImage(0);
    expect(api.uploadMediaDerivativeFallback).not.toHaveBeenCalled();
    hook.rerender({ visible: true });
    await waitFor(() => expect(images).toHaveLength(2));
    await loadImage(1);
    expect(api.uploadMediaDerivativeFallback).toHaveBeenCalledOnce();
    expect(api.uploadMediaDerivativeFallback).toHaveBeenCalledWith('visibility', 'new', 'fp', new Uint8Array([1, 2, 3]));
    expect(hook.result.current.status).toBe('ready');
  });
});
