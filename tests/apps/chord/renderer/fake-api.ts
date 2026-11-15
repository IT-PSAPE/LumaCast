// A typed, fully-mocked ChordDesktopAPI for renderer tests: every method is a
// vi.fn with the same inert default as the app's in-memory mock API, so a new
// method on the contract fails typecheck here once instead of in every test.
import { vi } from 'vitest';
import { createEmptyProject } from '../../../../apps/chord/shared/project-schema';
import type { ChordDesktopAPI, ExportSink, ImportedFile } from '../../../../apps/chord/shared/desktop-api';

export function createFakeChordApi(overrides: Partial<ChordDesktopAPI> = {}): ChordDesktopAPI {
  return {
    newProject: vi.fn(async () => ({ project: createEmptyProject('2026-01-01T00:00:00.000Z', 'new-project'), path: null })),
    openProject: vi.fn(async () => null),
    saveProject: vi.fn(async () => null),
    recentProjects: vi.fn(async () => []),
    writeRecovery: vi.fn(async () => {}),
    clearRecovery: vi.fn(async () => {}),
    listRecovery: vi.fn(async () => []),
    readRecovery: vi.fn(async () => null),
    createPortableCopy: vi.fn(async () => null),
    cancelPortableCopy: vi.fn(async () => {}),
    setDocumentState: vi.fn(async () => {}),
    documentNavigationReady: vi.fn(async () => {}),
    requestWindowClose: vi.fn(async () => false),
    importMedia: vi.fn(async () => null),
    admitFiles: vi.fn(async (): Promise<ImportedFile[]> => []),
    pathsForFiles: vi.fn(() => []),
    mediaUrl: vi.fn(async () => null),
    readCueFile: vi.fn(async () => ''),
    exportCues: vi.fn(async () => null),
    chooseExportPath: vi.fn(async () => null),
    exportOpen: vi.fn(async (path: string): Promise<ExportSink> => ({ id: 'sink-1', path })),
    exportWrite: vi.fn(async () => {}),
    exportClose: vi.fn(async () => {}),
    exportAbort: vi.fn(async () => {}),
    revealPath: vi.fn(async () => {}),
    showApplicationMenu: vi.fn(async () => {}),
    setEditableFocus: vi.fn(async () => {}),
    onMenuCommand: vi.fn(() => () => {}),
    onOpenProjectRequest: vi.fn(() => () => {}),
    onPortableCopyProgress: vi.fn(() => () => {}),
    ...overrides,
  };
}
