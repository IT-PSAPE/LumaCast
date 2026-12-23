// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { createDefaultProject, type StreamScene, type StreamSource } from '@lumacast/stream-model';
import { RuntimeVideoBank } from '../../../packages/stream-studio/src/canvas/runtime-video-bank';
import { createSource } from '../../../packages/stream-studio/src/shared/source-factory';
import { hiddenStandbySources, toRuntimeSource, type RuntimeSource } from '../../../packages/stream-studio/src/source/source-runtime';

const { output } = createDefaultProject('darwin');
const asset = (kind: 'image' | 'media', name: string, patch: Partial<StreamSource> = {}): StreamSource => ({
  ...createSource(kind, output, name), assetId: name, visible: false, ...(kind === 'media' ? { mediaKind: 'video' as const } : {}), ...patch,
});
const scene = (...sources: StreamSource[]) => ({ id: 'scene', name: 'Scene', sources }) as StreamScene;
const names = (sources: RuntimeSource[]) => sources.map((source) => source.name);

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

it('keeps only hidden pictures and video files ready, never something that would run unseen', () => {
  const live = ['camera', 'display', 'window', 'ndi', 'browser', 'microphone'] as const;
  const group = { ...createSource('group', output, 'Group'), visible: false, children: [asset('image', 'Inside', { visible: true })] };
  const sources = [
    ...live.map((kind) => ({ ...createSource(kind, output, kind), assetId: 'x', visible: false })),
    asset('media', 'Sound', { mediaKind: 'audio' }), asset('image', 'No file', { assetId: undefined }),
    group, asset('image', 'Lower third'), asset('media', 'Intro'),
  ];
  expect(names(hiddenStandbySources([scene(...sources), null], []))).toEqual(['Inside', 'Lower third', 'Intro']);
});

it('leaves out what is on screen already, and stops at a limit with the first scene first', () => {
  const shown = asset('image', 'Shown', { visible: true });
  const videos = ['One', 'Two', 'Three'].map((name) => asset('media', name));
  const pictures = Array.from({ length: 20 }, (_, index) => asset('image', `Picture ${index}`));
  const standby = hiddenStandbySources([scene(shown, videos[0]!), scene(...videos, ...pictures)], [toRuntimeSource(shown)]);
  expect(names(standby)).toEqual(['One', 'Two', ...pictures.slice(0, 12).map((source) => source.name)]);
});

it('shows a hidden picture and video with the elements that were loaded before', () => {
  const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => undefined);
  const [picture, video] = hiddenStandbySources([scene(asset('image', 'Lower third'), asset('media', 'Intro'))], []);
  const images = new Map<string, HTMLImageElement>();
  const elements = new Map<string, HTMLVideoElement>();
  const bank = (sources: RuntimeSource[], shown: string[]) => (
    <RuntimeVideoBank sources={sources} runtimes={new Map()} elements={elements} mediaElements={new Map()} images={images}
      activeSourceIds={new Set(shown)} programSourceIds={new Set(shown)} playbackSourceIds={new Set(shown)}
      onMediaElement={() => Promise.resolve()} onMediaPlaybackState={() => undefined} onBrowserElement={() => () => undefined} />
  );
  const view = render(bank([picture!, video!], []));
  const loaded = [images.get(picture!.id), elements.get(video!.id)];
  expect(loaded.map((element) => element?.src)).toEqual([expect.stringContaining('Lower'), expect.stringContaining('Intro')]);
  expect(play).not.toHaveBeenCalled();

  const [shownPicture, shownVideo] = [picture!, video!].map((source) => ({ ...source, visible: true }));
  view.rerender(bank([shownPicture!, shownVideo!], [picture!.id, video!.id]));
  expect([images.get(picture!.id), elements.get(video!.id)]).toEqual(loaded);
  expect(images.get(picture!.id)).toBe(loaded[0]);
  expect(elements.get(video!.id)).toBe(loaded[1]);
  view.unmount();
  expect(images.size + elements.size).toBe(0);
});
