// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StreamAPI, StreamSource } from '@lumacast/stream-model';
import { Toolbar } from '@lumacast/ui';
import { collectLibrarySources } from '../../../packages/stream-studio/src/library/source-library-model';
import { useOnlineVideos } from '../../../packages/stream-studio/src/features/media';
import { onlineVideoState, setOnlineVideoPlayback } from '../../../packages/stream-studio/src/source/online-video-playback';
import { OnlineVideoTransport } from '../../../packages/stream-studio/src/source/online-video-transport';
import { toRuntimeSource } from '../../../packages/stream-studio/src/source/source-runtime';
import { pictureTransform } from '../../../packages/stream-studio/src/source/source-transform';

const id = 'video';
const playing = { paused: false, ended: false, currentTime: 12, duration: 100 };
afterEach(() => { cleanup(); setOnlineVideoPlayback(id, null); });

function transport(locked = false) {
  const onControl = vi.fn();
  render(<Toolbar><OnlineVideoTransport runtimeId={id} shortcutId="v" name="Clip" scopeName="Program" locked={locked} onControl={onControl} /></Toolbar>);
  return onControl;
}
const button = (name: string) => screen.getByRole('button', { name });

describe('the controls of an online video', () => {
  it('wait for the video, then follow it', () => {
    const onControl = transport();
    expect((button('Play video') as HTMLButtonElement).disabled).toBe(true);
    act(() => setOnlineVideoPlayback(id, playing));
    expect(screen.getByRole('timer').textContent).toBe('0:12 / 1:40');
    fireEvent.click(button('Pause video'));
    fireEvent.click(button('Restart video'));
    fireEvent.click(button('Stop video'));
    expect(onControl.mock.calls).toEqual([[id, { type: 'toggle' }], [id, { type: 'restart' }], [id, { type: 'stop' }]]);
    act(() => setOnlineVideoPlayback(id, { ...playing, paused: true, ended: true }));
    expect(button('Replay video')).toBeTruthy();
  });

  it('offer no position for a live stream', () => {
    setOnlineVideoPlayback(id, { ...playing, duration: Infinity });
    transport();
    expect(screen.getByRole('timer').textContent).toBe('LIVE');
    expect(screen.queryByRole('slider')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Restart video' })).toBeNull();
  });

  it('do nothing while somebody else controls Program', () => {
    setOnlineVideoPlayback(id, playing);
    const onControl = transport(true);
    fireEvent.click(button('Pause video'));
    expect(onControl).not.toHaveBeenCalled();
  });
});

const source: StreamSource = {
  id, name: 'Clip', kind: 'online-video', url: 'https://example.com/v', visible: true, muted: false, volume: 1,
  transform: { x: 100, y: 0, width: 1600, height: 900 },
};

describe('useOnlineVideos', () => {
  function setup(program: string[], preview: string[]) {
    const api = { controlOnlineVideo: vi.fn(async () => undefined) };
    const runtime = toRuntimeSource(source);
    const { result } = renderHook(() => useOnlineVideos({
      api: api as unknown as StreamAPI, sources: [runtime], programSourceIds: new Set(program), previewSourceIds: new Set(preview), onError: vi.fn(),
    }));
    return { api, control: result.current, runtimeId: runtime.id };
  }

  it('pauses a video that is in neither Program nor Preview', () => {
    const runtimeId = toRuntimeSource(source).id;
    setOnlineVideoPlayback(runtimeId, playing);
    expect(setup([], [runtimeId]).api.controlOnlineVideo).not.toHaveBeenCalled();
    expect(setup([], []).api.controlOnlineVideo).toHaveBeenCalledWith(runtimeId, { type: 'pause' });
    setOnlineVideoPlayback(runtimeId, null);
  });

  it('shows where it seeks to before the page answers', () => {
    const { control, runtimeId, api } = setup([toRuntimeSource(source).id], []);
    act(() => setOnlineVideoPlayback(runtimeId, playing));
    act(() => control(runtimeId, { type: 'seek', time: 70 }));
    expect(onlineVideoState(runtimeId)?.currentTime).toBe(70);
    expect(api.controlOnlineVideo).toHaveBeenCalledWith(runtimeId, { type: 'seek', time: 70 });
    setOnlineVideoPlayback(runtimeId, null);
  });
});

describe('pictureTransform', () => {
  it('keeps an online video in its own shape, in the middle of its frame', () => {
    expect(pictureTransform(source, { width: 450, height: 900 })).toEqual({ x: 675, y: 0, width: 450, height: 900 });
  });

  it('fits what a crop leaves', () => {
    expect(pictureTransform({ ...source, crop: { left: 0, right: 0, top: 450, bottom: 0 } }, { width: 450, height: 900 })).toEqual({ x: 450, y: 0, width: 900, height: 900 });
  });

  it('stretches every other picture over its frame', () => {
    expect(pictureTransform({ ...source, kind: 'image' }, { width: 450, height: 900 })).toBe(source.transform);
  });
});

it('lists each link of the same site as its own source', () => {
  const sources = ['a', 'b', 'a'].map((name, index) => ({ ...source, id: String(index), url: `https://example.com/${name}` }));
  const entries = collectLibrarySources([{ id: 'scene', name: 'Scene', sources }]);
  expect(entries.map((entry) => entry.sourceIdsByScene.get('scene'))).toEqual([['0', '2'], ['1']]);
});
