// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { registerSlideRenderHost, renderContactSheet, renderSlideToImage, SlideRenderError, type SlideRenderJob } from '../../../apps/cast/renderer/rendering/slide-render';

const unregisters: Array<() => void> = [];
function registerRenderer(onJob?: (job: SlideRenderJob) => void) {
  const jobs: SlideRenderJob[] = [];
  const unregister = registerSlideRenderHost({
    enqueue(job) {
      jobs.push(job);
      if (onJob) { onJob(job); return; }
      const height = job.slideId === 'tall' ? 200 : 100;
      job.resolve({ slideId: job.slideId, width: job.width, height, format: job.format, dataUrl: 'data:image/png;base64,' + job.slideId });
    },
  });
  unregisters.push(unregister);
  return { jobs, unregister };
}
function canvasContext() {
  const context = { fillRect: vi.fn(), drawImage: vi.fn(), fillText: vi.fn(), fillStyle: '', font: '', textAlign: '', textBaseline: '' };
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/png;base64,sheet');
  return context;
}
function mockImages(fail = false) {
  const sources: string[] = [];
  vi.stubGlobal('Image', class {
    onload = () => {};
    onerror = () => {};
    set src(value: string) {
      sources.push(value);
      queueMicrotask(() => fail ? this.onerror() : this.onload());
    }
  });
  return sources;
}
afterEach(() => {
  for (const unregister of unregisters.splice(0)) unregister();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('slide contact sheets', () => {
  it('composes centered tiles and labels in row order using the requested dimensions', async () => {
    const { jobs } = registerRenderer();
    const ctx = canvasContext();
    const sources = mockImages();
    const result = await renderContactSheet(['one', 'tall', 'three'], { columns: 2, thumbnailWidth: 240, gap: 8 });
    expect(result).toEqual({
      slideId: 'one', slideIds: ['one', 'tall', 'three'], dataUrl: 'data:image/png;base64,sheet',
      width: 488, height: 464, format: 'png',
    });
    expect(jobs.map(({ slideId, width, format }) => [slideId, width, format])).toEqual([
      ['one', 240, 'png'], ['tall', 240, 'png'], ['three', 240, 'png'],
    ]);
    expect(sources).toEqual(['data:image/png;base64,one', 'data:image/png;base64,tall', 'data:image/png;base64,three']);
    // Slides without a background are black, as on an output, so that each one's edge can be seen.
    expect(ctx.fillRect.mock.calls).toEqual([[0, 0, 488, 464], [0, 0, 240, 100], [248, 0, 240, 200], [0, 236, 240, 100]]);
    expect(ctx.drawImage.mock.calls.map((call) => call.slice(1))).toEqual([
      [0, 0, 240, 100], [248, 0, 240, 200], [0, 236, 240, 100],
    ]);
    expect(ctx.fillText.mock.calls).toEqual([['1', 120, 214], ['2', 368, 214], ['3', 120, 450]]);
  });

  it('clamps columns, omits labels, and forwards single-slide defaults and options', async () => {
    const { jobs, unregister } = registerRenderer();
    const ctx = canvasContext();
    mockImages();
    await expect(renderSlideToImage('one', { width: 300, height: 200, format: 'jpeg', quality: 0.4, timeoutMs: 99 }))
      .resolves.toMatchObject({ width: 300, format: 'jpeg' });
    expect(jobs[0]).toMatchObject({ width: 300, height: 200, format: 'jpeg', quality: 0.4, timeoutMs: 99 });
    await expect(renderContactSheet(['one', 'two'], { columns: 0, thumbnailWidth: 200, gap: 5, label: false }))
      .resolves.toMatchObject({ width: 200, height: 205 });
    expect(ctx.fillText).not.toHaveBeenCalled();
    unregister();
    await expect(renderSlideToImage('one')).rejects.toMatchObject({ code: 'not-mounted' });
  });

  it('propagates empty input, missing canvas, tile decode and render errors', async () => {
    await expect(renderContactSheet([])).rejects.toMatchObject({ code: 'not-found' });
    registerRenderer();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    await expect(renderContactSheet(['one'])).rejects.toMatchObject({ code: 'capture-failed' });
    vi.restoreAllMocks();
    canvasContext();
    mockImages(true);
    await expect(renderContactSheet(['one'])).rejects.toMatchObject({ code: 'capture-failed' });
    registerRenderer((job) => job.reject(new Error('render failed') as never));
    await expect(renderContactSheet(['one'])).rejects.toThrow('render failed');
  });

  it('renders repeated slide IDs once and keeps every requested tile in order', async () => {
    const { jobs } = registerRenderer();
    const ctx = canvasContext();
    mockImages();
    const result = await renderContactSheet(['one', 'two', 'one']);
    expect(jobs.map(job => job.slideId)).toEqual(['one', 'two']);
    expect(ctx.drawImage).toHaveBeenCalledTimes(3);
    expect(result.slideIds).toEqual(['one', 'two', 'one']);
  });

  it('keeps the requested order when the selection changes during capture', async () => {
    const { jobs } = registerRenderer();
    const ids = ['one', 'two'];
    canvasContext();
    mockImages();
    const sheet = renderContactSheet(ids);
    ids.splice(0, 2, 'later', 'selection', 'changed');
    await expect(sheet).resolves.toMatchObject({ slideId: 'one', slideIds: ['one', 'two'] });
    expect(jobs.map(job => job.slideId)).toEqual(['one', 'two']);
  });

  it('keeps only one render outstanding and stops queuing at the first failure', async () => {
    const { jobs } = registerRenderer(() => {});
    const sheet = renderContactSheet(['one', 'missing', 'three']);
    const outstanding = jobs.length;
    jobs[0]!.reject(new SlideRenderError('not-found', 'Slide removed'));
    await expect(sheet).rejects.toMatchObject({ code: 'not-found' });
    expect(outstanding).toBe(1);
    expect(jobs).toHaveLength(1);
  });

  it('bounds even tiny contact sheets before enqueuing any renders', async () => {
    const { jobs } = registerRenderer();
    await expect(renderContactSheet(Array.from({ length: 257 }, (_, i) => String(i)), {
      columns: 257, thumbnailWidth: 1, gap: 0, label: false,
    })).rejects.toThrow(/256 slides/);
    expect(jobs).toHaveLength(0);
  });

  it('does not unregister a newer host when an older host is removed', async () => {
    const older = registerRenderer();
    const newer = registerRenderer();
    older.unregister();
    await expect(renderSlideToImage('one')).resolves.toMatchObject({ slideId: 'one' });
    expect(newer.jobs).toHaveLength(1);
    expect(newer.jobs[0]).toMatchObject({ width: 1280, timeoutMs: 10000, format: 'png' });
  });

  it('rejects impossible sheet sizes before rendering tiles or allocating a canvas', async () => {
    const { jobs } = registerRenderer();
    const create = vi.spyOn(document, 'createElement');
    await expect(renderContactSheet(['one'], { columns: 100_000, thumbnailWidth: 480 })).rejects.toMatchObject({ code: 'capture-failed' });
    await expect(renderContactSheet(['one'], { thumbnailWidth: Number.POSITIVE_INFINITY })).rejects.toMatchObject({ code: 'capture-failed' });
    await expect(renderContactSheet(['one'], { gap: -1 })).rejects.toMatchObject({ code: 'capture-failed' });
    expect(jobs).toHaveLength(0);
    expect(create).not.toHaveBeenCalled();
  });

  it('stops when a render host reports an invalid tile size', async () => {
    const { jobs } = registerRenderer(job => job.resolve({
      slideId: job.slideId, width: job.width, height: 0, format: 'png', dataUrl: 'data:,',
    }));
    await expect(renderContactSheet(['bad', 'next'])).rejects.toThrow('invalid tile size');
    expect(jobs).toHaveLength(1);
  });

  it('checks the aggregate tile height before allocation and rejects empty encodes', async () => {
    const { jobs } = registerRenderer((job) => job.resolve({ slideId: job.slideId, width: job.width, height: 8192, format: 'png', dataUrl: 'data:image/png;base64,tile' }));
    const create = vi.spyOn(document, 'createElement');
    await expect(renderContactSheet(['one', 'two'], { columns: 1, thumbnailWidth: 100 })).rejects.toMatchObject({ code: 'capture-failed' });
    expect(create).not.toHaveBeenCalled();
    expect(jobs).toHaveLength(1);
    registerRenderer();
    canvasContext();
    mockImages();
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:,');
    await expect(renderContactSheet(['one'])).rejects.toMatchObject({ code: 'capture-failed' });
  });
});
