// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getLayerVideoElement, isLayerVideoBroken, retainVideoSource, retryLayerVideo, useKVideo, warmVideoSource } from '@lumacast/canvas';
import { isMediaResuming } from '@lumacast/playback';

/** Stands in for the browser's player: `load()` and `error` behave as they do in Chromium. */
interface Player { video: HTMLVideoElement; paused: boolean; loads: number }
const players = new Map<HTMLMediaElement, Player>();
let clip = 0;
let src = '';
const options = { autoplay: true, loop: true, muted: false, playbackRate: 1.5 };
const latest = () => [...players.values()].at(-1)!;

beforeEach(() => {
  players.clear();
  src = `clip-${clip += 1}.mp4`;
  vi.useFakeTimers();
  const create = document.createElement.bind(document);
  vi.spyOn(document, 'createElement').mockImplementation(((tag: string) => {
    const element = create(tag);
    if (element instanceof HTMLVideoElement) players.set(element, { video: element, paused: true, loads: 0 });
    return element;
  }) as typeof document.createElement);
  const { prototype } = HTMLMediaElement;
  vi.spyOn(prototype, 'paused', 'get').mockImplementation(function (this: HTMLMediaElement) { return players.get(this)?.paused ?? true; });
  // The pool also lets go of players from the tests before.
  const change = (element: HTMLMediaElement, paused: boolean, loads = 0) => {
    const player = players.get(element);
    if (player) Object.assign(player, { paused, loads: player.loads + loads });
  };
  vi.spyOn(prototype, 'play').mockImplementation(function (this: HTMLMediaElement) {
    if (players.get(this)?.paused) this.dispatchEvent(new Event('play'));
    change(this, false);
    return Promise.resolve();
  });
  vi.spyOn(prototype, 'pause').mockImplementation(function (this: HTMLMediaElement) {
    if (players.get(this)?.paused === false) this.dispatchEvent(new Event('pause'));
    change(this, true);
  });
  vi.spyOn(prototype, 'load').mockImplementation(function (this: HTMLMediaElement) {
    change(this, true, 1);
    this.playbackRate = 1;
    this.currentTime = 0;
  });
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); });

const say = (video: HTMLVideoElement, ...types: string[]) => act(() => types.forEach((type) => video.dispatchEvent(new Event(type))));
function setDuration(video: HTMLVideoElement, duration: number) { Object.defineProperty(video, 'duration', { configurable: true, value: duration }); }
function open(duration = 60) {
  const handle = retainVideoSource(src, options);
  const player = latest();
  setDuration(player.video, duration);
  say(player.video, 'loadeddata');
  return { ...player, handle, player };
}
function failAt(video: HTMLVideoElement, time: number) {
  video.currentTime = time;
  // Chromium pauses it before it reports the error, and says nothing of that.
  Object.assign(players.get(video)!, { paused: true });
  say(video, 'error');
  return video.currentTime;
}
/** It plays on until the next spot. */
function playTo(video: HTMLVideoElement, time: number) {
  say(video, 'loadeddata');
  video.currentTime = time;
  say(video, 'timeupdate');
}

describe('a video that fails in the middle', () => {
  it('goes on from the same spot, then a little further each time, playing as it was', () => {
    const { video, player, handle } = open();
    const starts = [failAt(video, 10)];
    while (starts.length < 9) starts.push(failAt(video, video.currentTime));
    expect(starts).toEqual([10, 11, 12, 13, 14, 16, 18, 20, 23]);
    expect(player.paused).toBe(false);
    expect(video.playbackRate).toBe(1.5);
    expect(getLayerVideoElement(src)).toBe(video);
    expect(isMediaResuming(video)).toBe(true);
    say(video, 'loadeddata');
    expect(isMediaResuming(video)).toBe(false);
    handle.release();
  });

  it('passes every spot on its own, however many there are, round after round', () => {
    const { video, player, handle } = open(90);
    for (let round = 0; round < 3; round += 1) {
      for (let spot = 5; spot < 88; spot += 4) {
        // At the key frame before the spot, and still in it the first time.
        while (video.currentTime < spot + 0.5) failAt(video, Math.max(video.currentTime, spot));
        expect(video.currentTime).toBeLessThan(spot + 1.5);
        playTo(video, spot + 3);
      }
      playTo(video, 0);
    }
    expect(player.paused).toBe(false);
    expect(isLayerVideoBroken(src)).toBe(false);
    handle.release();
  });

  it('gets past half a minute of damage, and past another right after it', () => {
    const { video, handle } = open(300);
    const pass = (from: number, to: number) => {
      failAt(video, from);
      while (video.currentTime < to) failAt(video, video.currentTime);
      return video.currentTime;
    };
    expect(pass(10, 40)).toBeLessThan(48);
    playTo(video, video.currentTime + 1);
    expect(pass(video.currentTime, 60)).toBeLessThan(65);
    handle.release();
  });

  it('gives up only when nothing plays from the start to the end', () => {
    const { video, handle } = open(120);
    failAt(video, 60);
    let tries = 0;
    while (video.currentTime > 0) { failAt(video, video.currentTime); tries += 1; }
    expect(isLayerVideoBroken(src)).toBe(false);
    while (!isLayerVideoBroken(src) && tries < 60) { failAt(video, video.currentTime); tries += 1; }
    expect(isLayerVideoBroken(src)).toBe(true);
    expect(getLayerVideoElement(src)).toBeNull();
    expect(tries).toBeLessThan(40);
    handle.release();
  });

  it('stays paused when somebody pauses it between two tries', () => {
    const { video, player, handle } = open(120);
    for (let tries = 0; tries < 7; tries += 1) failAt(video, tries ? video.currentTime : 10);
    video.pause();
    for (let tries = 0; tries < 3; tries += 1) failAt(video, video.currentTime);
    expect(player.paused).toBe(true);
    expect(isLayerVideoBroken(src)).toBe(false);
    handle.release();
  });

  it('looks for a last picture in a few steps when half of a long file cannot be read', () => {
    const { video, player, handle } = open(3600);
    const ended = vi.fn();
    video.addEventListener('ended', ended);
    video.loop = false;
    failAt(video, 3500);
    const before = player.loads;
    while (video.currentTime > 1800) failAt(video, video.currentTime);
    expect(player.loads - before).toBeLessThan(40);
    expect(ended).toHaveBeenCalledOnce();
    expect(isLayerVideoBroken(src)).toBe(false);
    handle.release();
  });

  it('goes back to the start for a last picture when only that can be read', () => {
    const { video, handle } = open(100);
    video.loop = false;
    failAt(video, 90);
    while (video.currentTime > 25 && !isLayerVideoBroken(src)) failAt(video, video.currentTime);
    expect(video.currentTime).toBe(0);
    expect(isLayerVideoBroken(src)).toBe(false);
    failAt(video, 0);
    expect(isLayerVideoBroken(src)).toBe(true);
    handle.release();
  });

  it('survives a scrubber dragged back through a long damaged part', () => {
    const { video, handle } = open(600);
    for (let position = 400; position > 340; position -= 1) failAt(video, position);
    expect(isLayerVideoBroken(src)).toBe(false);
    handle.release();
  });

  it('gives up when something keeps putting it back on the same spot', () => {
    const { video, handle } = open(120);
    let tries = 0;
    while (!isLayerVideoBroken(src) && tries < 200) { failAt(video, 10); failAt(video, 10); tries += 2; }
    expect(tries).toBeLessThan(60);
    handle.release();
  });

  it('takes an end that cannot be read as the end of the video', () => {
    const { video, player, handle } = open(20);
    const ended = vi.fn();
    video.addEventListener('ended', ended);
    failAt(video, 19.5);
    expect(failAt(video, 19.5)).toBe(0);
    expect(player.paused).toBe(false);
    expect(ended).not.toHaveBeenCalled();
    say(video, 'loadeddata');
    video.currentTime = 5;
    say(video, 'timeupdate');
    video.loop = false;
    expect(failAt(video, 19.5)).toBe(17.5);
    expect(player.paused).toBe(true);
    expect(ended).toHaveBeenCalledOnce();
    // Scrubbing there says nothing about playing to the end.
    expect(failAt(video, 19.5)).toBe(17.5);
    expect(player.paused).toBe(true);
    expect(ended).toHaveBeenCalledOnce();
    handle.release();
  });

  it('does not call it the end when it could not play at all', () => {
    const { video, handle } = open(3);
    video.loop = false;
    for (let tries = 0; tries < 4; tries += 1) failAt(video, video.currentTime);
    expect(isLayerVideoBroken(src)).toBe(true);
    handle.release();
  });

  it('skips a spot it knows at once on the next round, and treats another spot as new', () => {
    const { video, handle } = open();
    failAt(video, 10);
    expect(failAt(video, 10)).toBe(11);
    say(video, 'loadeddata');
    video.currentTime = 13;
    say(video, 'timeupdate');
    expect(failAt(video, 10.1)).toBe(11);
    expect(failAt(video, 40)).toBe(40);
    handle.release();
  });

  it('goes on in a slide as well, with the same player', () => {
    const hook = renderHook(() => useKVideo(src, options));
    const { video } = latest();
    setDuration(video, 60);
    say(video, 'loadeddata');
    expect(hook.result.current).toEqual({ status: 'loaded', resource: video });
    expect(failAt(video, 10)).toBe(10);
    expect(hook.result.current).toEqual({ status: 'loaded', resource: video });
    video.loop = false;
    failAt(video, 0);
    for (let tries = 0; tries < 20; tries += 1) failAt(video, video.currentTime);
    expect(hook.result.current).toEqual({ status: 'broken' });
  });
});

describe('a video that cannot be opened', () => {
  it('is read again on request, or when it goes on the video layer after it was only kept ready', () => {
    const warm = warmVideoSource(src);
    const { video, loads } = latest();
    say(video, 'error');
    const handle = retainVideoSource(src, options);
    expect(latest().loads).toBe(loads + 1);
    say(video, 'error');
    expect(isLayerVideoBroken(src)).toBe(true);
    expect(getLayerVideoElement(src)).toBeNull();
    retryLayerVideo(src);
    expect(isLayerVideoBroken(src)).toBe(false);
    say(video, 'loadeddata');
    expect(getLayerVideoElement(src)).toBe(video);
    expect(latest().paused).toBe(false);
    const after = latest().loads;
    retryLayerVideo(src);
    expect(latest().loads).toBe(after);
    handle.release();
    warm.release();
  });

  it('may still play when only its start is damaged', () => {
    const handle = retainVideoSource(src, options);
    const { video } = latest();
    setDuration(video, 60);
    Object.defineProperty(video, 'error', { configurable: true, value: { code: 3 } });
    failAt(video, 0);
    expect(failAt(video, 0)).toBe(1);
    expect(isLayerVideoBroken(src)).toBe(false);
    say(video, 'loadeddata');
    expect(getLayerVideoElement(src)).toBe(video);
    handle.release();
  });
});

describe('a video that does not say how long it is', () => {
  it('is taken to its end and back before it is used', () => {
    const { video, player, handle } = open(Infinity);
    expect(getLayerVideoElement(src)).toBeNull();
    expect(video.currentTime).toBe(Number.MAX_SAFE_INTEGER);
    // Somebody sent it to its start meanwhile.
    video.currentTime = 0;
    say(video, 'seeked');
    expect(video.currentTime).toBe(Number.MAX_SAFE_INTEGER);
    setDuration(video, 42);
    say(video, 'seeked');
    expect(video.currentTime).toBe(0);
    say(video, 'seeked');
    expect(getLayerVideoElement(src)).toBe(video);
    expect(player.paused).toBe(false);
    handle.release();
  });

  it('plays without a length when that takes too long or the end cannot be read', () => {
    const slow = open(Infinity);
    vi.advanceTimersByTime(2_000);
    expect(slow.video.currentTime).toBe(0);
    say(slow.video, 'seeked');
    expect(getLayerVideoElement(src)).toBe(slow.video);
    slow.handle.release();
    src += '-cut';
    const cut = open(Infinity);
    say(cut.video, 'error', 'loadeddata');
    expect(getLayerVideoElement(src)).toBe(cut.video);
    expect(cut.video.currentTime).toBe(0);
    expect(cut.player.paused).toBe(false);
    cut.handle.release();
  });
});
