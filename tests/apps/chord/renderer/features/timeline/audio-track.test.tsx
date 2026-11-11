import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createTestProject, createTestStore, type TestChordStore } from '../../test-store';

let testStore: TestChordStore;

vi.mock('../../../../../../apps/chord/renderer/store', () => ({
  useChordStore: (selector: (state: TestChordStore) => unknown) => selector(testStore),
}));
vi.mock('../../../../../../apps/chord/renderer/features/timeline/use-audio-waveform', () => ({
  useAudioWaveform: () => ({ peaks: [] }),
}));

import { AudioTrack } from '../../../../../../apps/chord/renderer/features/timeline/audio-track';

const audio = { path: '/a.mp3', name: 'a.mp3', durationMs: 60_000 };

afterEach(cleanup);

describe('AudioTrack missing media', () => {
  it('shows a Relink action when the audio file is missing', () => {
    testStore = createTestStore({
      document: { project: createTestProject({ audio }), path: null },
      mediaMissing: { audio: true, background: false },
    });
    const relink = vi.fn();
    render(<AudioTrack onImportAudio={() => {}} onRelinkAudio={relink} />);
    expect(screen.getByText('Audio file missing')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Relink…' }));
    expect(relink).toHaveBeenCalledTimes(1);
  });

  it('shows the waveform canvas, not the warning, when audio is present', () => {
    testStore = createTestStore({ document: { project: createTestProject({ audio }), path: null } });
    render(<AudioTrack onImportAudio={() => {}} />);
    expect(screen.queryByText('Audio file missing')).toBeNull();
  });

  it('offers Import audio when the project has no audio', () => {
    testStore = createTestStore();
    const onImport = vi.fn();
    render(<AudioTrack onImportAudio={onImport} />);
    fireEvent.click(screen.getByRole('button', { name: 'Import audio' }));
    expect(onImport).toHaveBeenCalled();
  });
});
