// @vitest-environment jsdom
import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OnlineVideoState } from '@lumacast/stream-model';
import { driveOnlineVideo, type OnlineVideoReading } from '../../../packages/stream-host/src/online-video-page';
import { OnlineVideoPlayer } from '../../../packages/stream-host/src/online-video-player';
import { decodeSource } from '../../../packages/stream-host/src/source-decoder';

const want = { playing: false, loop: false, start: 0 };
const drive = (changes: Partial<Parameters<typeof driveOnlineVideo>[0]> = {}) => driveOnlineVideo({ ...want, ...changes }, 'data-mark');

/** jsdom has no media playback, so the video's state is kept here. */
function addVideo(width = 640, state = {}) {
  const video = document.createElement('video');
  const values = { readyState: 4, videoWidth: width, videoHeight: 360, duration: 100, currentTime: 3, paused: true, ...state };
  for (const key of Object.keys(values) as Array<keyof typeof values>) {
    Object.defineProperty(video, key, { configurable: true, get: () => values[key], set: (value: never) => { values[key] = value; } });
  }
  Object.defineProperty(video, 'seekable', { value: { length: 1, end: () => 500 } });
  // jsdom knows no popovers, and runs out of stack over their selector.
  video.matches = () => true;
  video.getBoundingClientRect = () => ({ width, height: 360 }) as DOMRect;
  video.play = vi.fn(async () => { values.paused = false; });
  video.pause = vi.fn(() => { values.paused = true; });
  document.body.append(video);
  return { video, values };
}

describe('the video in the page', () => {
  beforeEach(() => { document.body.innerHTML = ''; delete (globalThis as { lumacastVideo?: unknown }).lumacastVideo; });

  it('is the largest one, without its controls and with its sound', () => {
    addVideo(100);
    const { video } = addVideo(640);
    video.controls = true;
    video.muted = true;
    expect(drive()).toMatchObject({ ready: true, width: 640, duration: 100 });
    expect(video.hasAttribute('data-mark')).toBe(true);
    expect([video.controls, video.muted]).toEqual([false, false]);
  });

  it('starts playing only to load, then goes back to its start', () => {
    const { video, values } = addVideo(640, { readyState: 0, videoWidth: 0 });
    expect(drive({ start: 30 })?.ready).toBe(false);
    expect(video.play).toHaveBeenCalled();
    Object.assign(values, { readyState: 4, videoWidth: 640, currentTime: 32 });
    expect(drive({ start: 30 })).toMatchObject({ ready: true, currentTime: 30 });
    expect(values.paused).toBe(true);
  });

  it('stays paused and playing as asked, whatever the page does', () => {
    const { values } = addVideo();
    drive({ playing: true });
    expect(values.paused).toBe(false);
    values.paused = true;
    drive({ playing: true });
    expect(values.paused).toBe(false);
    drive();
    expect(values.paused).toBe(true);
  });

  it('stays at its end until it is moved, even if the player starts again', () => {
    const { video, values } = addVideo();
    drive({ playing: true });
    video.dispatchEvent(new Event('ended'));
    values.paused = false;
    expect(drive({ playing: true })?.ended).toBe(true);
    expect(values.paused).toBe(true);
    expect(drive({ playing: true, seek: 0 })).toMatchObject({ ended: false, currentTime: 0 });
    expect(values.paused).toBe(false);
  });

  it('joins a live stream where it is now and never loops it', () => {
    const { video } = addVideo(640, { duration: Infinity });
    expect(drive({ playing: true, loop: true, seek: Infinity })).toMatchObject({ duration: Infinity, currentTime: 500 });
    expect(video.loop).toBe(false);
  });

  it('does not move through YouTube’s adverts or take their end for the video’s', () => {
    const { video, values } = addVideo();
    document.body.classList.add('ad-showing');
    expect(drive({ playing: true, seek: 50 })).toMatchObject({ advert: true, duration: 0 });
    video.dispatchEvent(new Event('ended'));
    expect(values.currentTime).toBe(3);
    document.body.classList.remove('ad-showing');
    expect(drive({ playing: true, seek: 50 })).toMatchObject({ advert: false, ended: false, currentTime: 50 });
  });

  it('says when there is none', () => { expect(drive()).toBeNull(); });
});

describe('OnlineVideoPlayer', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  function setup(link = 'https://www.tiktok.com/@name/video/6718335390845095173') {
    const reading: OnlineVideoReading = { ready: true, advert: false, ended: false, currentTime: 0, duration: 10, width: 360, height: 640 };
    const asked: string[] = [];
    const contents = Object.assign(new EventEmitter(), {
      insertCSS: vi.fn(async () => ''), invalidate: vi.fn(), isDestroyed: () => false,
      loadURL: vi.fn((_url: string, _options: unknown): Promise<void> => Promise.resolve()),
      executeJavaScriptInIsolatedWorld: vi.fn(async (_world: number, [{ code }]: [{ code: string }]) => {
        asked.push(/\)\((\{ playing.+\}), "/.exec(code)![1]!);
        return { ...reading };
      }),
    });
    const resize = vi.fn();
    const states: OnlineVideoState[] = [];
    const player = new OnlineVideoPlayer(link, { contents: contents as never, width: 1920, height: 1080, resize, onState: (state) => { states.push(state); } });
    const opened = player.open();
    opened.catch(() => undefined);
    const pass = (time = 250) => vi.advanceTimersByTimeAsync(time);
    return { player, opened, contents, reading, asked, resize, states, pass, last: () => asked.at(-1)! };
  }

  it('opens the platform’s player and shows it once it holds only the video', async () => {
    const { player, opened, contents, resize, pass } = setup();
    expect(contents.loadURL.mock.calls[0]![0]).toContain('https://www.tiktok.com/player/v1/6718335390845095173?');
    await pass();
    expect(player.showing).toBe(false);
    await pass();
    await opened;
    expect(player.showing).toBe(true);
    expect(resize).toHaveBeenCalledWith(608, 1080);
  });

  it('follows a short link to the player', async () => {
    const { contents } = setup('https://vm.tiktok.com/ZMabcdef/');
    contents.emit('did-navigate', {}, 'https://www.tiktok.com/@name/video/6718335390845095173');
    expect(contents.loadURL.mock.lastCall![0]).toContain('/player/v1/6718335390845095173');
    contents.emit('did-navigate', {}, 'https://www.tiktok.com/@name/video/6718335390845095174');
    expect(contents.loadURL).toHaveBeenCalledTimes(2);
  });

  it('plays in Program, pauses outside it and stays paused when asked', async () => {
    const { player, pass, last } = setup();
    await pass(500);
    const enter = () => { player.setActivity({ active: true, programActive: true, resetOnEntry: false, frameRate: 30 }); return pass(); };
    const leave = () => { player.setActivity({ active: true, programActive: false, resetOnEntry: false, frameRate: 30 }); return pass(); };
    await enter();
    expect(last()).toContain('playing: true');
    await leave();
    expect(last()).toContain('playing: false');
    await enter();
    player.control({ type: 'pause' });
    await pass();
    player.control({ type: 'seek', time: 5 });
    await leave();
    await enter();
    expect(last()).toContain('playing: false');
  });

  it('restarts on entry when asked, and stops at the start', async () => {
    const { player, asked, pass } = setup('https://youtu.be/M7lc1UVf-VE?t=30');
    await pass(500);
    player.setActivity({ active: true, programActive: true, resetOnEntry: true, frameRate: 30 });
    await pass();
    expect(asked).toContainEqual('{ playing: true, loop: false, start: 30, seek: 30 }');
    player.control({ type: 'stop' });
    await pass();
    expect(asked).toContainEqual('{ playing: false, loop: false, start: 30, seek: 30 }');
  });

  it('reports a position once, and the end', async () => {
    const { reading, states, pass } = setup();
    await pass(1500);
    expect(states).toEqual([{ paused: true, ended: false, currentTime: 0, duration: 10 }]);
    Object.assign(reading, { ended: true, currentTime: 10 });
    await pass();
    expect(states.at(-1)).toEqual({ paused: true, ended: true, currentTime: 10, duration: 10 });
  });

  it('gives up on a page without a video', async () => {
    const { opened, contents, pass } = setup();
    contents.executeJavaScriptInIsolatedWorld.mockResolvedValue(null as never);
    await pass(31_000);
    await expect(opened).rejects.toThrow('No video could be played from this TikTok link.');
  });
});

describe('an online video in a project', () => {
  const source = {
    id: 'video', name: 'TikTok video', kind: 'online-video', url: 'https://www.tiktok.com/@name/video/6718335390845095173',
    visible: true, muted: false, volume: 1, transform: { x: 0, y: 0, width: 1920, height: 1080 },
  };

  it('keeps its link and playback settings', () => {
    const settings = { loop: true, showNothingWhenPlaybackEnds: false, restartPlaybackWhenActive: true };
    expect(decodeSource({ ...source, ...settings })).toMatchObject({ kind: 'online-video', url: source.url, ...settings });
  });

  it.each(['', 'file:///etc/hosts', 'https://user:secret@example.com/'])('refuses the link %s', (url) => {
    expect(() => decodeSource({ ...source, url })).toThrow();
  });
});
