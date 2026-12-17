import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';

// LumaCast's own program stays audible in Stream, exactly as in Show; every other mode silences it as before.

const fakes = vi.hoisted(() => ({
  state: { workbenchMode: 'show' as string, programMode: 'single' as string, programSingleSurface: 'program' as string },
  playback: vi.fn(),
}));

vi.mock('../../../../../../apps/cast/renderer/contexts/workbench-context', () => ({ useWorkbench: () => ({ state: fakes.state }) }));
vi.mock('../../../../../../apps/cast/renderer/contexts/canvas/canvas-context', () => ({ useProgramScene: () => ({ id: 'program' }) }));
vi.mock('../../../../../../apps/cast/renderer/runtime/ndi-audio-capture', () => ({ retainNdiAudioElement: vi.fn() }));
vi.mock('../../../../../../apps/cast/renderer/rendering/scene-video-playback', () => ({
  SceneVideoPlayback: (props: { audible: boolean; children: React.ReactNode }) => {
    fakes.playback(props.audible);
    return <>{props.children}</>;
  },
}));

import { ProgramVideoBoundary } from '../../../../../../apps/cast/renderer/features/playback/program-video-boundary';

afterEach(() => {
  cleanup();
  fakes.playback.mockClear();
  Object.assign(fakes.state, { workbenchMode: 'show', programMode: 'single', programSingleSurface: 'program' });
});

function audibleIn(mode: string, overrides: Partial<typeof fakes.state> = {}): boolean {
  Object.assign(fakes.state, { workbenchMode: mode, ...overrides });
  render(<ProgramVideoBoundary><span /></ProgramVideoBoundary>);
  return fakes.playback.mock.lastCall![0] as boolean;
}

describe('ProgramVideoBoundary', () => {
  it('is audible in Show', () => {
    expect(audibleIn('show')).toBe(true);
  });

  it('stays audible in Stream, so going there does not silence what was on air', () => {
    expect(audibleIn('stream')).toBe(true);
  });

  it.each(['item-editor', 'overlay-editor', 'theme-editor', 'stage-editor', 'automation-editor', 'settings'])('is silent in %s', (mode) => {
    expect(audibleIn(mode)).toBe(false);
  });

  it('follows the program-surface choice in Stream as it does in Show', () => {
    expect(audibleIn('stream', { programSingleSurface: 'monitor' })).toBe(false);
  });
});
