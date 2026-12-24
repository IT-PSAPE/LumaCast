// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createDefaultProject, type StreamProject, type StreamScene } from '@lumacast/stream-model';
import { createSource } from '../../../packages/stream-studio/src/shared/source-factory';
import { toRuntimeProject } from '../../../packages/stream-studio/src/source/source-runtime';

const clock = vi.hoisted(() => ({ starts: 0, running: 0 }));
vi.mock('../../../packages/stream-studio/src/canvas/composition-clock', () => ({
  isParked: () => false,
  startCompositionClock: () => { clock.starts += 1; clock.running += 1; return () => { clock.running -= 1; }; },
}));

import { CanvasComposition } from '../../../packages/stream-studio/src/canvas/canvas-composition';

beforeEach(() => {
  clock.starts = 0;
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({} as never);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const videos = new Map<string, HTMLVideoElement>();
const images = new Map<string, HTMLImageElement>();

/** Title shows Lower third inside it. Outro is on its own. */
function threeScenes(): StreamProject {
  const project = createDefaultProject('darwin');
  const scene = (id: string, sources: StreamScene['sources']): StreamScene => ({ id, name: id, sources });
  project.scenes = [
    scene('title', [createSource('scene', project.output, 'Nested', { referencedSceneId: 'lower-third' })]),
    scene('lower-third', [createSource('text', project.output, 'Name')]),
    scene('outro', [createSource('text', project.output, 'Goodbye')]),
  ];
  return project;
}

const rename = (project: StreamProject, id: string): StreamProject => ({
  ...project,
  scenes: project.scenes.map((scene) => scene.id === id
    ? { ...scene, sources: scene.sources.map((source) => ({ ...source, name: `${source.name}!` })) } : scene),
});

it('keeps the runtime scenes an edit did not touch', () => {
  const project = threeScenes();
  const before = toRuntimeProject(project).scenes;
  const after = toRuntimeProject(rename(project, 'outro')).scenes;
  expect(after.map((scene, index) => scene === before[index])).toEqual([true, true, false]);
  const resized = { ...project, output: { ...project.output, baseWidth: 1280, baseHeight: 720 } };
  expect(toRuntimeProject(resized).scenes[0]).not.toBe(before[0]);
});

it('restarts a picture only when a scene it draws has changed', () => {
  const picture = (project: StreamProject) => {
    const runtime = toRuntimeProject(project);
    return <CanvasComposition project={runtime} scene={runtime.scenes[0]!} videoElements={videos} imageElements={images} />;
  };
  let project = threeScenes();
  const view = render(picture(project));
  expect(clock.starts).toBe(1);
  view.rerender(picture(project = rename(project, 'outro')));
  expect(clock.starts).toBe(1);
  view.rerender(picture(project = rename(project, 'lower-third')));
  expect(clock.starts).toBe(2);
  view.rerender(picture(rename(project, 'title')));
  expect(clock.starts).toBe(3);
  expect(clock.running).toBe(1);
});
