import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createTestProject, createTestStore, type TestChordStore } from '../../test-store';

let testStore: TestChordStore;

vi.mock('../../../../../../apps/chord/renderer/store', () => ({
  useChordStore: (selector: (state: TestChordStore) => unknown) => selector(testStore),
}));
const waveform = vi.hoisted(() => ({ state: { peaks: [] as number[], status: 'ready' as 'loading' | 'ready' | 'unavailable' } }));
vi.mock('../../../../../../apps/chord/renderer/features/timeline/use-audio-waveform', () => ({
  useAudioWaveform: () => waveform.state,
}));

import { AudioTrack } from '../../../../../../apps/chord/renderer/features/timeline/audio-track';

const audio = { path: '/a.mp3', name: 'a.mp3', durationMs: 60_000 };

afterEach(() => {
  cleanup();
  waveform.state = { peaks: [], status: 'ready' };
});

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

  it.each([
    ['not-found', 'Audio file not found at /Users/me/a.mp3'],
    ['unsupported', 'Audio file type is not supported: a.mp3'],
    ['too-large', 'Audio file is too large to use: a.mp3'],
    ['unreadable', 'Audio file could not be read at /Users/me/a.mp3'],
  ] as const)('says why the audio file is missing (%s)', (reason, text) => {
    testStore = createTestStore({
      document: { project: createTestProject({ audio }), path: null },
      mediaMissing: { audio: true, background: false },
      mediaFailures: { audio: { path: '/Users/me/a.mp3', reason }, background: null },
    });
    render(<AudioTrack onImportAudio={() => {}} />);
    expect(screen.getByRole('alert')).toHaveTextContent(text);
    expect(screen.getByText(text)).toHaveAttribute('title', text);
  });

  it('shows the waveform canvas, not the warning, when audio is present', () => {
    testStore = createTestStore({ document: { project: createTestProject({ audio }), path: null } });
    render(<AudioTrack onImportAudio={() => {}} />);
    expect(screen.queryByText('Audio file missing')).toBeNull();
  });

  it('says so when the waveform cannot be produced, instead of a blank track', () => {
    waveform.state = { peaks: [], status: 'unavailable' };
    testStore = createTestStore({ document: { project: createTestProject({ audio }), path: null } });
    render(<AudioTrack onImportAudio={() => {}} />);
    expect(screen.getByRole('status')).toHaveTextContent('Waveform unavailable');
  });

  it('shows progress while the waveform is being read, and nothing once it is ready', () => {
    waveform.state = { peaks: [], status: 'loading' };
    testStore = createTestStore({ document: { project: createTestProject({ audio }), path: null } });
    const { unmount } = render(<AudioTrack onImportAudio={() => {}} />);
    expect(screen.getByRole('status')).toHaveTextContent('Reading waveform');
    unmount();
    waveform.state = { peaks: [0.5], status: 'ready' };
    render(<AudioTrack onImportAudio={() => {}} />);
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('offers Import audio when the project has no audio', () => {
    testStore = createTestStore();
    const onImport = vi.fn();
    render(<AudioTrack onImportAudio={onImport} />);
    fireEvent.click(screen.getByRole('button', { name: 'Import audio' }));
    expect(onImport).toHaveBeenCalled();
  });
});
