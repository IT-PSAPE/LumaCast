import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestProject, createTestStore, type TestChordStore } from '../../test-store';

let testStore: TestChordStore;

vi.mock('../../../../../../apps/chord/renderer/store', () => ({
  useChordStore: Object.assign(
    (selector: (state: TestChordStore) => unknown) => selector(testStore),
    { getState: () => testStore },
  ),
}));

import { useTimelineShortcuts } from '../../../../../../apps/chord/renderer/features/timeline/use-timeline-shortcuts';

function Harness() {
  useTimelineShortcuts();
  return (
    <div data-ui-region="workspace">
      <input aria-label="Lyric" />
      <textarea aria-label="Notes" />
      <button type="button">Plain</button>
    </div>
  );
}

function cueStore(overrides: Partial<TestChordStore> = {}): TestChordStore {
  return createTestStore({
    document: {
      project: createTestProject({
        cues: [{ id: 'a', startMs: 1000, endMs: 4000, text: 'Hi', override: null }],
      }),
      path: null,
    },
    selection: ['a'],
    playback: { playing: false, timeMs: 2500, loop: false },
    ...overrides,
  });
}

beforeEach(() => {
  testStore = cueStore();
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('useTimelineShortcuts: Undo, Redo and Delete ownership', () => {
  it('Cmd+Z undoes and Cmd+Shift+Z redoes when nothing editable has focus', () => {
    render(<Harness />);
    fireEvent.keyDown(window, { key: 'z', metaKey: true });
    expect(testStore.undo).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(window, { key: 'Z', metaKey: true, shiftKey: true });
    expect(testStore.redo).toHaveBeenCalledTimes(1);
    expect(testStore.undo).toHaveBeenCalledTimes(1);
  });

  it('plain z does nothing', () => {
    render(<Harness />);
    fireEvent.keyDown(window, { key: 'z' });
    expect(testStore.undo).not.toHaveBeenCalled();
  });

  it('typing in a field is not hijacked: undo, redo and delete are left to the field', () => {
    const { getByLabelText } = render(<Harness />);
    for (const field of [getByLabelText('Lyric'), getByLabelText('Notes')]) {
      for (const init of [
        { key: 'z', metaKey: true },
        { key: 'Z', metaKey: true, shiftKey: true },
        { key: 'Delete' },
        { key: 'Backspace' },
        { key: 'd', metaKey: true },
        { key: '[' },
        { key: ']' },
      ]) {
        const notPrevented = fireEvent.keyDown(field, init);
        expect(notPrevented).toBe(true);
      }
    }
    expect(testStore.undo).not.toHaveBeenCalled();
    expect(testStore.redo).not.toHaveBeenCalled();
    expect(testStore.deleteCues).not.toHaveBeenCalled();
    expect(testStore.duplicateCue).not.toHaveBeenCalled();
    expect(testStore.trimCue).not.toHaveBeenCalled();
  });

  it('Delete removes five selected cues through one batch action per keypress', () => {
    const ids = ['a', 'b', 'c', 'd', 'e'];
    testStore = cueStore({
      selection: ids,
      document: {
        project: createTestProject({
          cues: ids.map((id, index) => ({ id, startMs: index * 1000, endMs: null, text: id, override: null })),
        }),
        path: null,
      },
    });

    render(<Harness />);
    fireEvent.keyDown(window, { key: 'Delete' });
    expect(testStore.deleteCues).toHaveBeenCalledTimes(1);
    expect(testStore.deleteCues).toHaveBeenCalledWith(ids);
  });

  it('Delete with no selection does nothing', () => {
    testStore = cueStore({ selection: [] });
    render(<Harness />);
    fireEvent.keyDown(window, { key: 'Delete' });
    expect(testStore.deleteCues).not.toHaveBeenCalled();
  });
});

describe('useTimelineShortcuts: cue shortcuts', () => {
  it('Cmd+D duplicates the selected cue to the playhead', () => {
    render(<Harness />);
    fireEvent.keyDown(window, { key: 'd', metaKey: true });
    expect(testStore.duplicateCue).toHaveBeenCalledWith('a', 2500);
  });

  it('plain d does nothing', () => {
    render(<Harness />);
    fireEvent.keyDown(window, { key: 'd' });
    expect(testStore.duplicateCue).not.toHaveBeenCalled();
  });

  it('[ and ] set the selected cue in and out points at the playhead', () => {
    render(<Harness />);
    fireEvent.keyDown(window, { key: '[' });
    expect(testStore.trimCue).toHaveBeenLastCalledWith('a', 'start', 2500);
    fireEvent.keyDown(window, { key: ']' });
    expect(testStore.trimCue).toHaveBeenLastCalledWith('a', 'end', 2500);
  });

  it('[ and ] do nothing with no selection', () => {
    testStore = cueStore({ selection: [] });
    render(<Harness />);
    fireEvent.keyDown(window, { key: '[' });
    fireEvent.keyDown(window, { key: ']' });
    expect(testStore.trimCue).not.toHaveBeenCalled();
  });
});

describe('useTimelineShortcuts: overlays and focus outside the workspace', () => {
  function withOverlay(role: string, extra: Record<string, string> = {}) {
    const overlay = document.createElement('div');
    overlay.setAttribute('role', role);
    for (const [name, value] of Object.entries(extra)) overlay.setAttribute(name, value);
    const button = document.createElement('button');
    button.textContent = 'Save';
    overlay.append(button);
    document.body.append(overlay);
    return { overlay, button };
  }

  it.each(['dialog', 'alertdialog', 'menu'])('ignores every shortcut while a %s is open', (role) => {
    const { overlay, button } = withOverlay(role);
    render(<Harness />);
    for (const init of [
      { key: 'Backspace' }, { key: 'Delete' }, { key: 'a', metaKey: true }, { key: 'z', metaKey: true },
      { key: 'm' }, { key: 's' }, { key: 'l' }, { key: 't' }, { key: ' ' }, { key: 'ArrowRight' }, { key: 'Home' },
    ]) {
      fireEvent.keyDown(button, init);
      fireEvent.keyDown(window, init);
    }
    expect(testStore.deleteCues).not.toHaveBeenCalled();
    expect(testStore.select).not.toHaveBeenCalled();
    expect(testStore.undo).not.toHaveBeenCalled();
    expect(testStore.addCue).not.toHaveBeenCalled();
    expect(testStore.splitCueAt).not.toHaveBeenCalled();
    expect(testStore.togglePlay).not.toHaveBeenCalled();
    expect(testStore.stepFrames).not.toHaveBeenCalled();
    overlay.remove();
  });

  it('does not delete the selected cues behind an open confirm dialog', () => {
    const { overlay, button } = withOverlay('alertdialog', { 'aria-modal': 'true' });
    render(<Harness />);
    const proceeded = fireEvent.keyDown(button, { key: 'Backspace' });
    expect(proceeded).toBe(true);
    expect(testStore.deleteCues).not.toHaveBeenCalled();
    overlay.remove();
    fireEvent.keyDown(window, { key: 'Backspace' });
    expect(testStore.deleteCues).toHaveBeenCalledOnce();
  });

  it('ignores keys from focus outside the workspace but keeps them for the workspace and an unfocused window', () => {
    const { getByRole, getByTestId } = render(<>
      <Harness />
      <button type="button" data-testid="outside">Outside</button>
    </>);
    fireEvent.keyDown(getByTestId('outside'), { key: 'ArrowRight' });
    expect(testStore.stepFrames).not.toHaveBeenCalled();
    fireEvent.keyDown(getByRole('button', { name: 'Plain' }), { key: 'ArrowRight' });
    expect(testStore.stepFrames).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(document.body, { key: 'ArrowRight' });
    expect(testStore.stepFrames).toHaveBeenCalledTimes(2);
  });
});

describe('useTimelineShortcuts: focused control ownership', () => {
  it('leaves native-button Space to its activation handler and retains blank transport Space', () => {
    const { getByRole } = render(<Harness />);
    const button = getByRole('button', { name: 'Plain' });
    expect(fireEvent.keyDown(button, { key: ' ' })).toBe(true);
    expect(testStore.togglePlay).not.toHaveBeenCalled();
    expect(fireEvent.keyDown(window, { key: ' ' })).toBe(false);
    expect(testStore.togglePlay).toHaveBeenCalledOnce();
  });

  it('recognizes button owners through composed span and SVG descendants', () => {
    const { getByTestId } = render(<>
      <Harness />
      <button type="button"><span data-testid="native-child">Native child</span></button>
      <div role="button" tabIndex={0}><svg data-testid="custom-child" /></div>
    </>);
    for (const target of [getByTestId('native-child'), getByTestId('custom-child')]) {
      expect(fireEvent.keyDown(target, { key: ' ' })).toBe(true);
    }
    expect(testStore.togglePlay).not.toHaveBeenCalled();
  });

  it('honors a control that already prevented a shortcut', () => {
    const { getByTestId } = render(<>
      <Harness />
      <div data-testid="owned" onKeyDown={(event) => event.preventDefault()} />
    </>);
    const owned = getByTestId('owned');
    fireEvent.keyDown(owned, { key: ' ' });
    fireEvent.keyDown(owned, { key: 'ArrowRight' });
    fireEvent.keyDown(owned, { key: 'z', metaKey: true });
    expect(testStore.togglePlay).not.toHaveBeenCalled();
    expect(testStore.stepFrames).not.toHaveBeenCalled();
    expect(testStore.undo).not.toHaveBeenCalled();
  });

  it('preserves transport arrows on a button that does not handle them', () => {
    const { getByRole } = render(<Harness />);
    fireEvent.keyDown(getByRole('button', { name: 'Plain' }), { key: 'ArrowRight' });
    expect(testStore.stepFrames).toHaveBeenCalledExactlyOnceWith(1);
  });
});

describe('useTimelineShortcuts: modifiers and focus on bare-key commands', () => {
  const bare = ['s', 'm', 'l', 't', ' ', '[', ']'] as const;

  it.each(bare)('%s with Ctrl, Meta or Alt does nothing', (key) => {
    render(<Harness />);
    for (const mods of [{ ctrlKey: true }, { metaKey: true }, { altKey: true }]) {
      fireEvent.keyDown(window, { key, ...mods });
    }
    expect(testStore.splitCueAt).not.toHaveBeenCalled();
    expect(testStore.addCue).not.toHaveBeenCalled();
    expect(testStore.setLoop).not.toHaveBeenCalled();
    expect(testStore.setTool).not.toHaveBeenCalled();
    expect(testStore.togglePlay).not.toHaveBeenCalled();
  });

  it('plain s, l and t still act', () => {
    render(<Harness />);
    fireEvent.keyDown(window, { key: 's' });
    fireEvent.keyDown(window, { key: 'l' });
    fireEvent.keyDown(window, { key: 't' });
    expect(testStore.splitCueAt).toHaveBeenCalledWith('a', 2500);
    expect(testStore.setLoop).toHaveBeenCalledWith(true);
    expect(testStore.setTool).toHaveBeenCalledWith('tap');
  });

  it('Ctrl+S is not swallowed (default not prevented)', () => {
    render(<Harness />);
    const notPrevented = fireEvent.keyDown(window, { key: 's', ctrlKey: true });
    expect(notPrevented).toBe(true);
  });

  it('ignores bare keys while an editable field is focused even if the event targets window', () => {
    const { getByLabelText } = render(<Harness />);
    getByLabelText('Lyric').focus();
    fireEvent.keyDown(window, { key: 's' });
    fireEvent.keyDown(window, { key: 'm' });
    expect(testStore.splitCueAt).not.toHaveBeenCalled();
    expect(testStore.addCue).not.toHaveBeenCalled();
  });
});

describe('useTimelineShortcuts: keyboard cue move and trim', () => {
  const FRAME = 1000 / 30;

  it('Alt+Arrow moves the selected cue one frame without stepping the playhead', () => {
    render(<Harness />);
    expect(fireEvent.keyDown(window, { key: 'ArrowRight', altKey: true })).toBe(false);
    expect(testStore.moveCues).toHaveBeenCalledTimes(1);
    const [ids, delta] = vi.mocked(testStore.moveCues).mock.calls[0]!;
    expect(ids).toEqual(['a']);
    expect(delta).toBeCloseTo(FRAME, 5);
    fireEvent.keyDown(window, { key: 'ArrowLeft', altKey: true });
    expect(vi.mocked(testStore.moveCues).mock.calls[1]![1]).toBeCloseTo(-FRAME, 5);
    expect(testStore.stepFrames).not.toHaveBeenCalled();
  });

  it('Alt+Shift+Arrow trims the end and Ctrl+Alt+Arrow trims the start', () => {
    render(<Harness />);
    fireEvent.keyDown(window, { key: 'ArrowRight', altKey: true, shiftKey: true });
    expect(testStore.trimCue).toHaveBeenLastCalledWith('a', 'end', 4000 + FRAME);
    fireEvent.keyDown(window, { key: 'ArrowLeft', altKey: true, ctrlKey: true });
    expect(testStore.trimCue).toHaveBeenLastCalledWith('a', 'start', 1000 - FRAME);
    expect(testStore.beginTransaction).toHaveBeenCalledTimes(2);
    expect(testStore.endTransaction).toHaveBeenCalledTimes(2);
    expect(testStore.stepFrames).not.toHaveBeenCalled();
  });

  it('does nothing to cues from typing in a field, and plain arrows still step the playhead', () => {
    const { getByLabelText } = render(<Harness />);
    fireEvent.keyDown(getByLabelText('Lyric'), { key: 'ArrowRight', altKey: true });
    expect(testStore.moveCues).not.toHaveBeenCalled();
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    expect(testStore.stepFrames).toHaveBeenCalledWith(1);
  });
});
