import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ChordDesktopAPI, PortableCopyProgress, PortableCopyResult } from '../../../../../apps/chord/shared/desktop-api';

const mocks = vi.hoisted(() => ({ api: null as ChordDesktopAPI | null }));
vi.mock('../../../../../apps/chord/renderer/api', () => ({ getApi: () => mocks.api }));

import { createEmptyProject } from '../../../../../apps/chord/shared/project-schema';
import { createFakeChordApi } from '../fake-api';
import { cancelPortableProjectCopy, startPortableProjectCopy } from '../../../../../apps/chord/renderer/shell/portable-copy-flow';
import { useShellUiState } from '../../../../../apps/chord/renderer/shell/shell-ui-state';
import { PortableCopyDialog } from '../../../../../apps/chord/renderer/shell/portable-copy-dialog';

let api: ChordDesktopAPI;
let report: ((progress: PortableCopyProgress) => void) | null;
const settle = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };

beforeEach(() => {
  report = null;
  api = createFakeChordApi({
    onPortableCopyProgress: vi.fn((callback) => {
      report = callback;
      return () => { report = null; };
    }),
  });
  mocks.api = api;
  useShellUiState.setState({ portableCopy: null });
});

afterEach(() => {
  cleanup();
  useShellUiState.setState({ portableCopy: null });
  vi.clearAllMocks();
});

describe('portable project copy flow', () => {
  it('shows actual byte progress and resolves to a success state', async () => {
    const document = {
      project: { ...createEmptyProject('2026-11-15T00:00:00.000Z', 'original'), title: 'Unsaved changes' },
      path: '/projects/song.lumachord',
    };
    api.createPortableCopy = vi.fn(async () => ({
      folderPath: '/destination/song (Portable)',
      projectPath: '/destination/song (Portable)/Unsaved changes.lumachord',
    }));

    startPortableProjectCopy(document);
    const copying = useShellUiState.getState().portableCopy!;
    expect(copying.status).toBe('choosing');
    expect(api.createPortableCopy).toHaveBeenCalledWith(copying.jobId, document);
    report?.({
      jobId: copying.jobId,
      phase: 'copying',
      bytesCopied: 50,
      bytesTotal: 100,
      filesCopied: 0,
      filesTotal: 1,
      currentFile: 'song.mp3',
    });
    expect(useShellUiState.getState().portableCopy).toMatchObject({ status: 'copying', progress: { bytesCopied: 50, bytesTotal: 100 } });
    await settle();
    expect(useShellUiState.getState().portableCopy).toMatchObject({ status: 'success', result: { folderPath: '/destination/song (Portable)' } });
    expect(document.project.id).toBe('original');
    expect(document.path).toBe('/projects/song.lumachord');
  });

  it('requests cancellation and closes the flow when main confirms the abort', async () => {
    let rejectCopy!: (error: Error) => void;
    api.createPortableCopy = vi.fn(() => new Promise<PortableCopyResult | null>((_resolve, reject) => { rejectCopy = reject; }));
    const document = { project: createEmptyProject('2026-11-15T00:00:00.000Z', 'original'), path: null };

    startPortableProjectCopy(document);
    const jobId = useShellUiState.getState().portableCopy!.jobId;
    cancelPortableProjectCopy(jobId);
    expect(api.cancelPortableCopy).toHaveBeenCalledWith(jobId);
    expect(useShellUiState.getState().portableCopy?.status).toBe('cancelling');
    const abort = new Error('Portable copy cancelled.');
    abort.name = 'AbortError';
    rejectCopy(abort);
    await settle();
    expect(useShellUiState.getState().portableCopy).toBeNull();
  });

  it('Show Folder reveals only the folder returned by main', async () => {
    useShellUiState.setState({ portableCopy: {
      jobId: 'copy-job', status: 'success', progress: null, error: null,
      result: { folderPath: '/scratch/Portable Copy', projectPath: '/scratch/Portable Copy/Song.lumachord' },
    } });
    render(<PortableCopyDialog />);
    fireEvent.click(screen.getByRole('button', { name: 'Show Folder' }));
    await settle();
    expect(api.revealPath).toHaveBeenCalledWith('/scratch/Portable Copy');
  });
});
