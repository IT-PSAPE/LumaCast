import { renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { useRuntimeScopes } from '../../../../apps/stream/renderer/features/scenes/use-runtime-scopes';
import type { UseProgramResult } from '../../../../apps/stream/renderer/features/scenes/use-program';
import { getOriginSourceId } from '../../../../apps/stream/renderer/source/source-runtime';
import { createDefaultProject, type StreamProject, type StreamScene, type StreamSource } from '../../../../apps/stream/shared/desktop-api';

const slides = ['one', 'two', 'three'].map((assetId) => ({ assetId, assetExtension: 'png', name: assetId }));

function slideshow(id: string, settings: Partial<StreamSource> = {}): StreamSource {
  return {
    id,
    name: id,
    kind: 'slideshow',
    visible: true,
    muted: false,
    volume: 1,
    transform: { x: 0, y: 0, width: 100, height: 100 },
    slideshowImages: slides,
    slideshowAutoAdvance: false,
    slideshowIntervalSeconds: 10,
    slideshowLoop: false,
    restartPlaybackWhenActive: false,
    ...settings,
  };
}

function snapshot(prefix: string, reverse: boolean): StreamProject {
  const base = createDefaultProject();
  const aliases = [
    slideshow(`${prefix}-m`, { slideshowAutoAdvance: true, slideshowIntervalSeconds: 5, slideshowLoop: true, restartPlaybackWhenActive: true }),
    slideshow(`${prefix}-z`, { slideshowAutoAdvance: true, slideshowIntervalSeconds: 1, slideshowLoop: true, restartPlaybackWhenActive: true }),
    slideshow(`${prefix}-a`, { slideshowAutoAdvance: false, slideshowIntervalSeconds: 10, slideshowLoop: false, restartPlaybackWhenActive: false }),
  ];
  const reference: StreamSource = {
    id: `${prefix}-reference`, name: 'Nested scene', kind: 'scene', visible: true, muted: false, volume: 1,
    transform: { x: 0, y: 0, width: 100, height: 100 }, referencedSceneId: `${prefix}-nested`,
  };
  const grouped: StreamSource = {
    id: `${prefix}-group`, name: 'Group', kind: 'group', visible: true, muted: false, volume: 1,
    transform: { x: 0, y: 0, width: 100, height: 100 },
    children: reverse ? [aliases[1]!, aliases[0]!] : [aliases[0]!, aliases[1]!],
  };
  const rootSources = reverse ? [reference, grouped] : [grouped, reference];
  const root: StreamScene = { id: `${prefix}-root`, name: 'Root', sources: rootSources };
  const nested: StreamScene = { id: `${prefix}-nested`, name: 'Nested', sources: [aliases[2]!] };
  return {
    ...base,
    activeSceneId: root.id,
    liveSceneId: root.id,
    scenes: reverse ? [nested, root] : [root, nested],
  };
}

function programResult(programProject: StreamProject, outgoingProject: StreamProject): UseProgramResult {
  const programScene = programProject.scenes.find((scene) => scene.id === programProject.liveSceneId)!;
  const outgoingScene = outgoingProject.scenes.find((scene) => scene.id === outgoingProject.liveSceneId)!;
  return {
    programSnapshot: null,
    programProject,
    programScene,
    programSceneId: programScene.id,
    outgoingSnapshot: null,
    outgoingProject,
    outgoingScene,
    canTransition: () => false,
    commitProgram: () => false,
    finishOutgoingProgram: () => undefined,
    resetForWorkspaceChange: () => undefined,
  };
}

describe('useRuntimeScopes slideshow settings', () => {
  it('keeps the stable Program owner ahead of outgoing aliases across reversed group and reference order', () => {
    const resolve = (reverse: boolean) => {
      const programProject = snapshot('program', reverse);
      const outgoingProject = snapshot('outgoing', reverse);
      const program = programResult(programProject, outgoingProject);
      const { result, unmount } = renderHook(() => useRuntimeScopes(createDefaultProject(), program));
      const variants = result.current.slideshowPlaybackSources;
      const resolved = variants.map((source) => ({ origin: getOriginSourceId(source), ...source }));
      unmount();
      return resolved;
    };

    const forward = resolve(false);
    const reversed = resolve(true);

    expect(forward.map(({ origin }) => origin)).toEqual(['outgoing-a', 'program-a']);
    expect(reversed.map(({ origin }) => origin)).toEqual(['outgoing-a', 'program-a']);
    expect(forward.at(-1)).toMatchObject({
      origin: 'program-a', slideshowAutoAdvance: false, slideshowIntervalSeconds: 10,
      slideshowLoop: false, restartPlaybackWhenActive: false,
    });
    expect(reversed.at(-1)).toMatchObject({
      origin: 'program-a', slideshowAutoAdvance: false, slideshowIntervalSeconds: 10,
      slideshowLoop: false, restartPlaybackWhenActive: false,
    });
    expect(forward[0]?.id).toBe(forward[1]?.id);
    expect(reversed[0]?.id).toBe(reversed[1]?.id);
  });
});
