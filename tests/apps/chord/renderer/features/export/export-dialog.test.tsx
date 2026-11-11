import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestProject, createTestStore, type TestChordStore } from '../../test-store';

let testStore: TestChordStore;
const start = vi.fn(async (..._args: unknown[]) => {});
const cancel = vi.fn();
const confirmChoice = vi.fn<(...args: unknown[]) => Promise<string | null>>();

vi.mock('../../../../../../apps/chord/renderer/store', () => ({
  useChordStore: Object.assign(
    (selector: (state: TestChordStore) => unknown) => selector(testStore),
    { getState: () => testStore },
  ),
}));
vi.mock('../../../../../../apps/chord/renderer/features/export/use-export', () => ({
  useExport: () => ({ start, cancel }),
}));
vi.mock('../../../../../../apps/chord/renderer/components/confirm-dialog', () => ({
  confirmChoice: (...args: unknown[]) => confirmChoice(...args),
}));

import { ExportDialog } from '../../../../../../apps/chord/renderer/features/export/export-dialog';

const audio = { path: '/a.mp3', name: 'a.mp3', durationMs: 60_000 };
const image = { kind: 'image' as const, media: { path: '/b.png', name: 'b.png', durationMs: null }, fit: 'cover' as const, dim: 0, blur: 0, loop: false };

function withMedia(overrides: Partial<TestChordStore> & { project?: Parameters<typeof createTestProject>[0] } = {}) {
  const { project, ...rest } = overrides;
  testStore = createTestStore({ document: { project: createTestProject(project), path: null }, ...rest });
}

beforeEach(() => {
  confirmChoice.mockReset();
  withMedia();
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('ExportDialog', () => {
  it('starts a video export directly when no media is missing', async () => {
    render(<ExportDialog open onClose={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Export' }));
    await waitFor(() => expect(start).toHaveBeenCalledTimes(1));
    expect(confirmChoice).not.toHaveBeenCalled();
    expect(start.mock.calls[0]).toEqual([expect.objectContaining({ kind: 'video' }), { allowMissingBackground: false }]);
  });

  it('asks before exporting without missing audio and drops audio on confirm', async () => {
    withMedia({ project: { audio }, media: { audioUrl: null, backgroundUrl: null } });
    confirmChoice.mockResolvedValue('continue');
    render(<ExportDialog open onClose={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Export' }));
    await waitFor(() => expect(start).toHaveBeenCalledTimes(1));
    expect(confirmChoice).toHaveBeenCalledWith('Audio file missing', expect.any(Array), 'Audio file missing — export without audio?');
    expect(start.mock.calls[0]![0]).toEqual(expect.objectContaining({ includeAudio: false }));
  });

  it('does not export when the missing-audio prompt is cancelled', async () => {
    withMedia({ project: { audio }, media: { audioUrl: null, backgroundUrl: null } });
    confirmChoice.mockResolvedValue('cancel');
    render(<ExportDialog open onClose={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Export' }));
    await waitFor(() => expect(confirmChoice).toHaveBeenCalled());
    expect(start).not.toHaveBeenCalled();
  });

  it('requires confirmation for a missing background and passes the allowance', async () => {
    withMedia({ project: { background: image }, media: { audioUrl: null, backgroundUrl: null } });
    confirmChoice.mockResolvedValue('continue');
    render(<ExportDialog open onClose={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Export' }));
    await waitFor(() => expect(start).toHaveBeenCalledTimes(1));
    expect(start.mock.calls[0]![1]).toEqual({ allowMissingBackground: true });
  });

  it('shows progress and a Cancel action while exporting', () => {
    withMedia({ exportJob: { status: 'rendering', percent: 40, etaMs: 5000, outputPath: '/x.mp4', error: null } });
    render(<ExportDialog open onClose={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(cancel).toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Export' })).toBeNull();
  });

  it('shows the failure message', () => {
    withMedia({ exportJob: { status: 'failed', percent: 0, etaMs: null, outputPath: null, error: 'Boom' } });
    render(<ExportDialog open onClose={() => {}} />);
    expect(screen.getByText('Boom')).toBeInTheDocument();
  });

  it('offers reveal and close once done', () => {
    withMedia({ exportJob: { status: 'done', percent: 100, etaMs: 0, outputPath: '/x.mp4', error: null } });
    render(<ExportDialog open onClose={() => {}} />);
    expect(screen.getByRole('button', { name: 'Show in Finder' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Export' })).toBeNull();
  });
});
