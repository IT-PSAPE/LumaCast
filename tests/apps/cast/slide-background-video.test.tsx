// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.mock('react-konva', () => ({ Group: () => null, Image: () => null, Rect: () => null }));

import { SceneSlideBackgroundMedia } from '../../../packages/canvas/src/scene-slide-background-media';

let players: Set<HTMLMediaElement>;
const sources = () => [...players].map((player) => player.getAttribute('src') ?? 'released');
beforeEach(() => {
  players = new Set();
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(function (this: HTMLMediaElement) {
    if (this.getAttribute('src')) players.add(this);
  });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

it('keeps one player for the slides that share a background video', () => {
  const background = (slideId: string, src: string) => (
    <SceneSlideBackgroundMedia kind="video" src={src} ownerId={slideId} fit="cover" width={1920} height={1080} surface="monitor" />
  );
  const view = render(background('one', 'video:loop'));
  expect(sources()).toEqual(['video:loop']);
  view.rerender(background('two', 'video:loop'));
  expect(sources()).toEqual(['video:loop']);
  view.rerender(background('three', 'video:other'));
  expect(sources()).toEqual(['released', 'video:other']);
});
