import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createTestStore, type TestChordStore } from '../../test-store';

let testStore: TestChordStore;

vi.mock('../../../../../../apps/chord/renderer/store', () => ({
  useChordStore: (selector: (state: TestChordStore) => unknown) => selector(testStore),
}));

import { Inspector } from '../../../../../../apps/chord/renderer/features/inspector/inspector';

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('Inspector', () => {
  it('shows the empty state on the Cue tab with nothing selected', () => {
    testStore = createTestStore({ inspectorTab: 'cue', selection: [] });
    render(<Inspector onImportBackground={() => {}} />);
    expect(screen.getByText('No lyrics yet')).toBeInTheDocument();
  });

  it('asks for a selection once cues exist', () => {
    const project = createTestStore().document.project;
    testStore = createTestStore({
      inspectorTab: 'cue',
      selection: [],
      document: { project: { ...project, cues: [{ id: 'a', startMs: 0, endMs: null, text: 'Hello', override: null }] }, path: null },
    });
    render(<Inspector onImportBackground={() => {}} />);
    expect(screen.getByText('Select a lyric on the timeline')).toBeInTheDocument();
  });

  it('detach toggle on the Cue tab calls detachCue for a linked cue', () => {
    const project = createTestStore().document.project;
    testStore = createTestStore({
      inspectorTab: 'cue',
      selection: ['a'],
      document: {
        project: { ...project, cues: [{ id: 'a', startMs: 0, endMs: null, text: 'Hello', override: null }] },
        path: null,
      },
    });
    render(<Inspector onImportBackground={() => {}} />);
    const toggle = screen.getByLabelText('Detach from theme');
    fireEvent.click(toggle);
    expect(testStore.detachCue).toHaveBeenCalledWith('a');
  });

  it('relink toggle on the Cue tab calls relinkCue for a detached cue', () => {
    const project = createTestStore().document.project;
    testStore = createTestStore({
      inspectorTab: 'cue',
      selection: ['a'],
      document: {
        project: { ...project, cues: [{ id: 'a', startMs: 0, endMs: null, text: 'Hello', override: {} }] },
        path: null,
      },
    });
    render(<Inspector onImportBackground={() => {}} />);
    const toggle = screen.getByLabelText('Detach from theme');
    fireEvent.click(toggle);
    expect(testStore.relinkCue).toHaveBeenCalledWith('a');
  });

  it('the multi-cue inspector deletes five selected cues through one batch action', () => {
    const project = createTestStore().document.project;
    const ids = ['a', 'b', 'c', 'd', 'e'];
    testStore = createTestStore({
      inspectorTab: 'cue',
      selection: ids,
      document: {
        project: {
          ...project,
          cues: ids.map((id, index) => ({ id, startMs: index * 1000, endMs: null, text: id, override: null })),
        },
        path: null,
      },
    });

    render(<Inspector onImportBackground={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Delete 5 cues' }));

    expect(testStore.deleteCues).toHaveBeenCalledTimes(1);
    expect(testStore.deleteCues).toHaveBeenCalledWith(ids);
  });

  it('theme tab edits (font size) call setTheme with the merged text style', () => {
    testStore = createTestStore({ inspectorTab: 'theme' });
    render(<Inspector onImportBackground={() => {}} />);
    const input = screen.getByLabelText('Font size');
    fireEvent.change(input, { target: { value: '80' } });
    fireEvent.blur(input);
    expect(testStore.setTheme).toHaveBeenCalledWith({
      text: { ...testStore.document.project.theme.text, fontSize: 80 },
    });
  });

  it('theme tab position quick action ("Center horizontally") calls setTheme', () => {
    testStore = createTestStore({ inspectorTab: 'theme' });
    render(<Inspector onImportBackground={() => {}} />);
    fireEvent.click(screen.getByText('Center horizontally'));
    expect(testStore.setTheme).toHaveBeenCalledTimes(1);
    const [patch] = vi.mocked(testStore.setTheme).mock.calls[0]!;
    expect(patch.box?.x).toBeTypeOf('number');
  });
});

describe('Inspector tabs and background relink', () => {
  const bg = { kind: 'image' as const, media: { path: '/b.png', name: 'b.png', durationMs: null }, fit: 'cover' as const, dim: 0, blur: 0, loop: false };

  it('switches tabs through setInspectorTab', () => {
    testStore = createTestStore({ inspectorTab: 'cue' });
    render(<Inspector onImportBackground={() => {}} />);
    fireEvent.click(screen.getByRole('tab', { name: 'Theme' }));
    expect(testStore.setInspectorTab).toHaveBeenCalledWith('theme');
  });

  it('shows the Theme tab content when selected', () => {
    testStore = createTestStore({ inspectorTab: 'theme' });
    render(<Inspector onImportBackground={() => {}} />);
    expect(screen.getByText('Background')).toBeInTheDocument();
  });

  it('shows a missing-background banner with Relink on the Theme tab', () => {
    const base = createTestStore();
    testStore = createTestStore({
      inspectorTab: 'theme',
      document: { project: { ...base.document.project, background: bg }, path: null },
      mediaMissing: { audio: false, background: true },
    });
    const relink = vi.fn();
    render(<Inspector onImportBackground={() => {}} onRelinkBackground={relink} />);
    expect(screen.getByText('Background file missing')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Relink…' }));
    expect(relink).toHaveBeenCalledTimes(1);
  });

  it('says why the background could not be used', () => {
    const base = createTestStore();
    testStore = createTestStore({
      inspectorTab: 'theme',
      document: { project: { ...base.document.project, background: bg }, path: null },
      mediaMissing: { audio: false, background: true },
      mediaFailures: { audio: null, background: { path: '/clips/bg.mp4', reason: 'not-found' } },
    });
    render(<Inspector onImportBackground={() => {}} />);
    expect(screen.getByText('Background file not found at /clips/bg.mp4')).toBeInTheDocument();
  });

  it('hides the banner when the background resolves', () => {
    const base = createTestStore();
    testStore = createTestStore({ inspectorTab: 'theme', document: { project: { ...base.document.project, background: bg }, path: null } });
    render(<Inspector onImportBackground={() => {}} />);
    expect(screen.queryByText('Background file missing')).toBeNull();
  });

  it('shows visible Start and End labels for the cue timing fields', () => {
    const project = createTestStore().document.project;
    testStore = createTestStore({
      inspectorTab: 'cue',
      selection: ['a'],
      document: { project: { ...project, cues: [{ id: 'a', startMs: 0, endMs: null, text: 'Hello', override: null }] }, path: null },
    });
    render(<Inspector onImportBackground={() => {}} />);
    expect(screen.getAllByText('Start').some((node) => !node.classList.contains('sr-only'))).toBe(true);
    expect(screen.getAllByText('End').some((node) => !node.classList.contains('sr-only'))).toBe(true);
  });

  it('Escape in the cue text returns focus to the cue clip', () => {
    const project = createTestStore().document.project;
    testStore = createTestStore({
      inspectorTab: 'cue',
      selection: ['a'],
      document: { project: { ...project, cues: [{ id: 'a', startMs: 0, endMs: null, text: 'Hello', override: null }] }, path: null },
    });
    render(<><div role="option" aria-selected="true" tabIndex={0} data-cue-id="a">Hello</div><Inspector onImportBackground={() => {}} /></>);
    const field = screen.getByLabelText('Cue text');
    field.focus();
    fireEvent.keyDown(field, { key: 'Escape' });
    expect(screen.getByRole('option')).toHaveFocus();
  });
});
