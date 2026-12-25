// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RenderScene } from '@lumacast/composition';
import type { RendererActionId } from '@lumacast/protocol';
import { executeRendererAction, type RendererActionContexts } from '../../../apps/cast/renderer/application/agent/renderer-action-executors';
import { buildRenderScene } from '../../../apps/cast/renderer/rendering/build-render-scene';
import { registerLiveView } from '../../../apps/cast/renderer/rendering/live-view';
import { registerSlideRenderHost, type SlideRenderJob } from '../../../apps/cast/renderer/rendering/slide-render';
import { renderingAsset, renderingElement, renderingSlide } from './fixtures/rendering-scenes';

vi.mock('../../../apps/cast/renderer/features/playback', () => ({}));
const players = vi.hoisted(() => new Map<string, HTMLVideoElement>());
vi.mock('../../../apps/cast/renderer/rendering/scene-video-playback', () => ({ programVideo: (src: string) => players.get(src) ?? null }));

const byId = <T extends { id: string }>(items: T[]) => new Map(items.map((item) => [item.id, item]));
const text = (id: string, words: string) => renderingElement(id, 'text', { text: words } as never);

/** A lyric of `count` slides, and one of each thing that can be looked at. */
function show(count = 3) {
  const lyric = { id: 'song', type: 'lyric', title: 'Amazing Grace' };
  const slides = Array.from({ length: count }, (_, index) => renderingSlide(`s${index + 1}`, { lyricId: 'song', presentationId: null, tagId: index === 0 ? 'verse' : null } as never));
  const image = { ...renderingAsset('cast-media://sky.jpg'), id: 'sky', name: 'Sky' };
  const clip = { ...renderingAsset('cast-media://clip.mp4', 'video'), id: 'clip', name: 'Clip', duration: 12 };
  const song = { ...renderingAsset('cast-media://song.mp3', 'audio'), id: 'sound', name: 'Sound' };
  const theme = { id: 'theme', name: 'Dark', width: 1920, height: 1080, background: { type: 'image', src: image.src, mediaAssetId: null, fit: 'cover' }, elements: [{ ...text('words', 'Lyrics'), payload: { text: 'Lyrics', fontFamily: 'Inter', fontSize: 80, color: '#ffffff', alignment: 'center' } }] };
  const stage = { id: 'stage', name: 'Band', width: 1280, height: 720, elements: [text('clock', '{{clock}}')] };
  const content = {
    liveSlidesById: byId(slides), slideTagsById: byId([{ id: 'verse', name: 'Verse 1' }]),
    slideElementsBySlideId: new Map(slides.map(({ id }, index) => [id, index === 1 ? [] : [text(`t-${id}`, `Line ${index + 1}\nof the song that goes on for longer than a label`)]])),
    resolveItemRef: (ref: { id: string } | null) => (ref?.id === 'song' ? lyric : ref?.id === 'empty' ? { ...lyric, id: 'empty', title: 'Empty' } : null),
    slidesForItemRef: (ref: { id: string } | null) => (ref?.id === 'song' ? slides : []),
    overlaysById: byId([]), stagesById: byId([stage]), presentationThemesById: byId([theme]), lyricThemesById: byId([]), overlayThemesById: byId([]),
    mediaAssets: [image, clip, song], mediaAssetsById: byId([image, clip, song]),
  };
  const transport = { getCurrentTime: () => 4.26, duration: 12, isPlaying: true, muted: false, volume: 0.8, loopEnabled: false };
  const contexts = {
    content, automationRun: (id: string) => (id === 'running' ? { outcome: null } : null),
    slides: { slides: [], liveSlide: slides[0] },
    automation: { state: { automations: [{ id: 'running', name: 'Open' }, { id: 'idle', name: 'Close' }] } },
    playback: {
      layers: { contentLayerVisible: true, activeOverlays: [{ overlayId: 'lower', name: 'Lower Third', opacity: 1 }], mediaLayerAsset: image, videoLayerAsset: null as unknown },
      video: transport, audio: { ...transport, currentAudioAsset: song }, stage: { currentStageId: 'stage', message: { text: 'Wrap up' } },
    },
    timers: {
      timers: [{ id: 'sermon', name: 'Sermon', createdAt: 'x', updatedAt: 'x' }, { id: 'break', name: 'Break' }],
      runStates: { sermon: { status: 'running' } }, readings: { sermon: { text: '12:30', seconds: 750, phase: 'normal' } },
    },
  };
  const run = (id: RendererActionId, params: unknown = {}) => executeRendererAction(id, params, contexts as unknown as RendererActionContexts) as Promise<Record<string, unknown>>;
  return { run, contexts, slides, clip };
}

let jobs: SlideRenderJob[] = [], drawn: string[] = [], stop: (() => void)[] = [];
beforeEach(() => {
  jobs = [];
  drawn = [];
  stop = [registerSlideRenderHost({ enqueue(job) {
    jobs.push(job);
    // As the real one: a video is opened only when nothing stands in for it.
    const { videoPicture } = job, sources = JSON.stringify(job.scene ?? {}).match(/cast-media:\/\/\w+\.mp4/g) ?? [];
    for (const src of sources) if (videoPicture?.(src) === undefined) job.videoTime?.(src, 12);
    job.resolve({ slideId: job.slideId, width: job.width, height: Math.round(job.width * 9 / 16), format: job.format, dataUrl: `data:image/${job.format};base64,${job.slideId}` });
  } })];
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ fillRect: vi.fn(), drawImage: vi.fn(), fillText: (label: string) => { drawn.push(label); } } as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockImplementation((type) => `data:${type};base64,sheet`);
  vi.stubGlobal('Image', class { onload = () => {}; set src(_value: string) { queueMicrotask(() => this.onload()); } });
});
afterEach(() => { for (const end of stop) end(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('looking at slides', () => {
  it('shows a whole lyric in one grid by its item, each slide with its number, tag and first words', async () => {
    const result = await show().run('slide.renderContactSheet', { itemRef: { type: 'lyric', id: 'song' } });
    expect(result).toMatchObject({ total: 3, format: 'jpeg', dataUrl: 'data:image/jpeg;base64,sheet', slides: [
      { number: 1, slideId: 's1', label: 'Verse 1: Line 1 of the song that goes on for lon…' }, { number: 2, slideId: 's2', label: 'Blank' }, { number: 3, slideId: 's3' },
    ] });
    expect(result).not.toHaveProperty('more');
    expect(drawn).toHaveLength(3);
    expect(drawn[0]).toMatch(/^1 · Verse 1: Line 1/);
    expect(drawn[1]).toBe('2 · Blank');
    expect(result.width as number).toBeLessThanOrEqual(1560);
  });

  it('gives a long one in pages and says how to see the rest', async () => {
    const { run } = show(60);
    const first = await run('slide.renderContactSheet', { itemRef: { type: 'lyric', id: 'song' } });
    expect(first).toMatchObject({ total: 60, page: 1, pages: 2, more: 'This is 1 to 48 of 60. Ask for page 2 to see the next ones.' });
    expect(jobs).toHaveLength(48);
    const second = await run('slide.renderContactSheet', { itemRef: { type: 'lyric', id: 'song' }, page: 2 });
    expect((second.slides as object[])[0]).toMatchObject({ number: 49, slideId: 's49' });
    expect(second).not.toHaveProperty('more');
    await expect(run('slide.renderContactSheet', { itemRef: { type: 'lyric', id: 'song' }, page: 3 })).rejects.toThrow('page must be 1 to 2');
  });

  it('says what is wrong with what was asked for', async () => {
    const { run } = show();
    await expect(run('slide.renderContactSheet', {})).rejects.toThrow('Give either itemRef or slideIds');
    await expect(run('slide.renderContactSheet', { slideIds: ['s1'], itemRef: { type: 'lyric', id: 'song' } })).rejects.toThrow('Give either itemRef or slideIds');
    await expect(run('slide.renderContactSheet', { itemRef: { type: 'lyric', id: 'gone' } })).rejects.toThrow('no lyric with the id gone');
    await expect(run('slide.renderContactSheet', { itemRef: { type: 'lyric', id: 'empty' } })).rejects.toThrow('“Empty” has no slides yet.');
    expect(jobs).toEqual([]);
  });

  it('shows one slide large, small enough to send', async () => {
    expect(await show().run('slide.render', { slideId: 's1' })).toMatchObject({ slideId: 's1', width: 1280, format: 'jpeg', label: expect.stringMatching(/^Verse 1/) });
    expect(jobs[0]).toMatchObject({ quality: 0.85 });
  });
});

describe('looking at designs and media', () => {
  it('draws one large, and its elements only when asked, with media by id', async () => {
    const { run } = show();
    const plain = await run('preview.render', { items: [{ type: 'theme', id: 'theme' }] });
    expect(plain.items).toEqual([{ type: 'theme', id: 'theme', name: 'Dark' }]);
    expect(jobs[0]!.scene).toMatchObject({ width: 1920, slide: { background: { type: 'image' } } });
    const { items } = await run('preview.render', { items: [{ type: 'theme', id: 'theme' }], includeElements: true });
    expect(items).toMatchObject([{ themeType: 'presentation', background: { type: 'image', assetId: 'sky' }, elements: [{ id: 'words', payload: { text: 'Lyrics' } }] }]);
    expect(JSON.stringify(items)).not.toContain('cast-media');
  });

  it('ends a sheet between two tiles once it is stopped', async () => {
    const { contexts } = show();
    let left = 2;
    const stopped = (id: RendererActionId, params: unknown) => executeRendererAction(id, params, contexts as unknown as RendererActionContexts, () => left-- <= 0);
    await expect(stopped('slide.renderContactSheet', { itemRef: { type: 'lyric', id: 'song' } })).rejects.toThrow('stopped');
    expect(jobs.map(({ slideId }) => slideId)).toEqual(['s1', 's2']);
    left = 1;
    await expect(stopped('preview.render', { items: [{ type: 'stage', id: 'stage' }, { type: 'media', id: 'sky' }] })).rejects.toThrow('stopped');
    expect(jobs).toHaveLength(3);
  });

  it('draws several in a grid with their names', async () => {
    const { items } = await show().run('preview.render', { items: [{ type: 'stage', id: 'stage' }, { type: 'media', id: 'sky' }] });
    expect(items).toMatchObject([{ number: 1, type: 'stage', name: 'Band' }, { number: 2, type: 'media', name: 'Sky', mediaType: 'image' }]);
    expect(drawn).toEqual(['1 · Band', '2 · Sky']);
  });

  it('shows a frame of a video, at the second asked for', async () => {
    const { run, clip } = show();
    expect((await run('preview.render', { items: [{ type: 'media', id: 'clip' }] })).items).toMatchObject([{ second: 1, duration: 12 }]);
    await run('preview.render', { items: [{ type: 'media', id: 'clip' }], second: 9 });
    expect(jobs.map((job) => job.videoTime?.(clip.src, 12))).toEqual([1, 9]);
    // An imported video has no known length until it is opened.
    clip.duration = null as never;
    expect((await run('preview.render', { items: [{ type: 'media', id: 'clip' }], second: 30 })).items).toEqual([{ type: 'media', id: 'clip', name: 'Clip', mediaType: 'video', second: 12, duration: 12 }]);
    clip.duration = 12;
    await expect(run('preview.render', { items: [{ type: 'media', id: 'clip' }], second: 13 })).rejects.toThrow('“Clip” is 12 seconds long');
  });

  it('opens no video while another one is live: it shows the library’s picture, or says when it can', async () => {
    const { run, clip } = show();
    let live = true;
    stop.push(registerLiveView({ ask: () => {}, isVideoLive: () => live }));
    const look = () => run('preview.render', { items: [{ type: 'media', id: 'clip' }], second: 9 });
    await expect(look()).rejects.toThrow('“Clip”: not shown. It can be looked at once the live video or Stream has ended.');
    Object.assign(clip, { thumbnailSrc: 'cast-media://clip.jpg' });
    const shown = await look();
    expect(shown).toMatchObject({ videos: '“Clip”: the library’s picture, because a video or Stream is live.' });
    expect((shown.items as object[])[0]).not.toHaveProperty('second');
    expect(jobs[1]!.videoPicture?.(clip.src)).toBe('cast-media://clip.jpg');
    live = false;
    const after = await look();
    expect(after).not.toHaveProperty('videos');
    expect(after.items).toMatchObject([{ second: 9 }]);
    expect(jobs[2]!.videoPicture?.(clip.src)).toBeUndefined();
  });

  it('refuses what cannot be seen or is not there', async () => {
    const { run } = show();
    await expect(run('preview.render', { items: [{ type: 'media', id: 'sound' }] })).rejects.toThrow('is audio, so there is nothing to look at');
    await expect(run('preview.render', { items: [{ type: 'overlay', id: 'gone' }] })).rejects.toThrow('no overlay with the id gone');
    await expect(run('preview.render', { items: [] })).rejects.toThrow('at least one');
  });
});

describe('looking at what is live', () => {
  const scene = buildRenderScene(renderingSlide('s1'), [text('t', 'Line')]);
  const live = (program: RenderScene = scene) => {
    const screen = { scene: program, binding: {} as never };
    stop.push(registerLiveView({
      isVideoLive: () => false,
      ask: (answer) => answer({ program: screen, stage: screen, outputs: [{ id: 'main', on: true, status: 'unavailable', error: 'Display is gone' }] }),
    }));
  };

  it('draws Program from the live state, and says so, with what is on and wrong', async () => {
    live();
    const result = await show().run('output.getLive');
    expect(result).toMatchObject({
      screen: 'program', how: expect.stringContaining('not captured from a screen'),
      slide: { slideId: 's1', visible: true, item: { title: 'Amazing Grace' }, number: 1, of: 3 },
      overlays: [{ overlayId: 'lower', name: 'Lower Third' }], media: { assetId: 'sky' }, video: null,
      audio: { name: 'Sound', playing: true, second: 4.3 }, stage: { layout: { name: 'Band' }, message: 'Wrap up' },
      runningAutomations: [{ automationId: 'running', name: 'Open' }],
      outputs: [{ error: 'Display is gone' }],
    });
    // As the output draws it: missing media is left out, and a video shows the frame its own player has.
    expect(jobs[0]).toMatchObject({ surface: 'show', scene });
    players.set('cast-media://bg.mp4', Object.defineProperties(document.createElement('video'), { readyState: { value: 4 }, videoWidth: { value: 1920 }, videoHeight: { value: 1080 } }));
    expect(jobs[0]!.videoPicture?.('cast-media://bg.mp4')).toBe('data:image/jpeg;base64,sheet');
    // Never opened, whether or not something plays.
    expect(jobs[0]!.videoPicture?.('cast-media://else.mp4')).toBeNull();
  });

  it('draws the stage screen when asked, and fails when nothing can be read', async () => {
    const { run } = show();
    await expect(run('output.getLive')).rejects.toThrow('cannot be read right now');
    live();
    expect(await run('output.getLive', { screen: 'stage' })).toMatchObject({ screen: 'stage' });
    expect(jobs[0]).toMatchObject({ surface: 'stage' });
  });
});

it('lists timers with what they show now', async () => {
  expect(await show().run('timer.list')).toEqual([
    { id: 'sermon', name: 'Sermon', status: 'running', shows: '12:30', seconds: 750, phase: 'normal' }, { id: 'break', name: 'Break', status: 'idle' },
  ]);
});
