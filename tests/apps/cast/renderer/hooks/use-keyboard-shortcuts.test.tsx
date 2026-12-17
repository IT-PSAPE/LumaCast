import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import { menuCommandClaimRegistry } from '@lumacast/commands';

const fakes = vi.hoisted(() => {
  const overlayStack = {
    rootElement: null,
    stack: [] as string[],
    baseZIndex: 1,
    register: vi.fn(),
    unregister: vi.fn(),
  };
  return {
    cast: { setStatusText: vi.fn(), undo: vi.fn(), redo: vi.fn() },
    commandPalette: { open: vi.fn() },
    slides: {
      slides: [],
      currentSlide: null,
      currentSlideIndex: 0,
      isOutputArmedOnCurrent: false,
      activateSlide: vi.fn(),
      takeSlide: vi.fn(),
      goNext: vi.fn(),
      goPrev: vi.fn(),
      deleteSlide: vi.fn(),
      setCurrentSlideIndex: vi.fn(),
    },
    elements: {
      selectedElementId: null as string | null,
      effectiveElements: [
        { id: 'visible', payload: {} },
        { id: 'locked', payload: { locked: true } },
        { id: 'hidden', payload: { visible: false } },
      ],
      selectElements: vi.fn(),
      clearSelection: vi.fn(),
      deleteSelected: vi.fn(),
      nudgeSelection: vi.fn(),
      copySelection: vi.fn(),
      cutSelection: vi.fn(),
      pasteSelection: vi.fn(),
      duplicateSelection: vi.fn(),
      groupSelection: vi.fn().mockResolvedValue(null),
      ungroupSelection: vi.fn().mockResolvedValue([]),
      undo: vi.fn(),
      redo: vi.fn(),
    },
    deckBrowser: { setSlideBrowserMode: vi.fn() },
    clearAllOutput: vi.fn(),
    workbench: {
      state: { workbenchMode: 'show' },
      overlayStack,
    },
  };
});

vi.mock('../../../../../apps/cast/renderer/contexts/app-context', () => ({
  useCast: () => fakes.cast,
}));
vi.mock('../../../../../apps/cast/renderer/contexts/slide-context', () => ({
  useSlides: () => fakes.slides,
}));
vi.mock('../../../../../apps/cast/renderer/contexts/canvas/canvas-context', () => ({
  useElements: () => fakes.elements,
}));
vi.mock('../../../../../apps/cast/renderer/features/items/deck-browser-context', () => ({
  useDeckBrowser: () => fakes.deckBrowser,
}));
vi.mock('../../../../../apps/cast/renderer/contexts/command-palette-context', () => ({
  useCommandPalette: () => fakes.commandPalette,
}));
vi.mock('../../../../../apps/cast/renderer/contexts/workbench-context', () => ({
  useWorkbench: () => fakes.workbench,
}));
vi.mock('../../../../../apps/cast/renderer/hooks/use-clear-all-output', () => ({
  useClearAllOutput: () => fakes.clearAllOutput,
}));

import { useKeyboardShortcuts } from '../../../../../apps/cast/renderer/application/use-keyboard-shortcuts';

function keyDown(key: string, opts: Partial<Pick<KeyboardEvent, 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey'>> = {}): KeyboardEvent {
  return new KeyboardEvent('keydown', {
    key,
    bubbles: true,
    cancelable: true,
    metaKey: opts.metaKey ?? false,
    ctrlKey: opts.ctrlKey ?? false,
    shiftKey: opts.shiftKey ?? false,
    altKey: opts.altKey ?? false,
  });
}

function dispatchOn(target: EventTarget, event: KeyboardEvent): void {
  act(() => {
    target.dispatchEvent(event);
  });
}

beforeEach(() => {
  menuCommandClaimRegistry.reset();
  fakes.workbench.overlayStack.stack.length = 0;
  fakes.workbench.state.workbenchMode = 'show';
});

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
  vi.clearAllMocks();
});

describe('useKeyboardShortcuts — out-of-scope contexts', () => {
  it('selects all movable canvas elements with either platform shortcut', () => {
    fakes.workbench.state.workbenchMode = 'item-editor';
    renderHook(() => useKeyboardShortcuts());
    const event = keyDown('a', { ctrlKey: true });
    dispatchOn(window, event);
    expect(fakes.elements.selectElements).toHaveBeenCalledWith(['visible']);
    expect(event.defaultPrevented).toBe(true);
  });

  it('leaves select-all in a text field to the browser', () => {
    fakes.workbench.state.workbenchMode = 'item-editor';
    const input = document.createElement('input');
    document.body.appendChild(input);
    renderHook(() => useKeyboardShortcuts());
    const event = keyDown('a', { metaKey: true });
    dispatchOn(input, event);
    expect(fakes.elements.selectElements).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(false);
  });

  it('does not run the app copy on a focused editable input, lets the browser own the chord, and claims the parallel menu command', () => {
    const input = document.createElement('input');
    document.body.appendChild(input);
    renderHook(() => useKeyboardShortcuts());

    const event = keyDown('c', { metaKey: true });
    dispatchOn(input, event);

    expect(fakes.elements.copySelection).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(false);
    expect(menuCommandClaimRegistry.consume('edit.copy')).toBe(true);
  });

  it('does not run takeSlide on Enter inside an editable textarea and still claims it', () => {
    const textarea = document.createElement('textarea');
    document.body.appendChild(textarea);
    renderHook(() => useKeyboardShortcuts());

    const event = keyDown('Enter');
    dispatchOn(textarea, event);

    expect(fakes.slides.takeSlide).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(false);
    expect(menuCommandClaimRegistry.consume('playback.takeSlide')).toBe(true);
  });

  it('treats a target inside a data-shortcuts-scope="ignore" region as out of scope', () => {
    const scope = document.createElement('div');
    scope.setAttribute('data-shortcuts-scope', 'ignore');
    const button = document.createElement('button');
    scope.appendChild(button);
    document.body.appendChild(scope);
    renderHook(() => useKeyboardShortcuts());

    const event = keyDown('c', { metaKey: true });
    dispatchOn(button, event);

    expect(fakes.elements.copySelection).not.toHaveBeenCalled();
    expect(menuCommandClaimRegistry.consume('edit.copy')).toBe(true);
  });

  it('treats a target inside a contenteditable region as out of scope', () => {
    const editable = document.createElement('div');
    editable.setAttribute('contenteditable', 'true');
    const child = document.createElement('span');
    editable.appendChild(child);
    document.body.appendChild(editable);
    renderHook(() => useKeyboardShortcuts());

    const event = keyDown('v', { metaKey: true });
    dispatchOn(child, event);

    expect(fakes.elements.pasteSelection).not.toHaveBeenCalled();
    expect(menuCommandClaimRegistry.consume('edit.paste')).toBe(true);
  });
});

describe('useKeyboardShortcuts — modal overlay scope', () => {
  it('suppresses app shortcuts behind an open overlay and claims the chord', () => {
    fakes.workbench.overlayStack.stack.push('some-overlay');
    const button = document.createElement('button');
    document.body.appendChild(button);
    renderHook(() => useKeyboardShortcuts());

    const event = keyDown('Delete');
    dispatchOn(button, event);

    expect(fakes.elements.deleteSelected).not.toHaveBeenCalled();
    expect(fakes.slides.deleteSlide).not.toHaveBeenCalled();
    expect(menuCommandClaimRegistry.consume('edit.delete')).toBe(true);
  });

  it('suppresses the previous/next slide arrows behind an open overlay', () => {
    fakes.workbench.overlayStack.stack.push('some-overlay');
    const button = document.createElement('button');
    document.body.appendChild(button);
    renderHook(() => useKeyboardShortcuts());

    dispatchOn(button, keyDown('ArrowRight'));

    expect(fakes.slides.goNext).not.toHaveBeenCalled();
    expect(fakes.slides.setCurrentSlideIndex).not.toHaveBeenCalled();
    expect(menuCommandClaimRegistry.consume('playback.nextSlide')).toBe(true);
  });

  it('claims the chord even when another listener already consumed the key, so the macOS menu cannot fall through', () => {
    fakes.workbench.overlayStack.stack.push('a-dialog');
    renderHook(() => useKeyboardShortcuts());

    const event = keyDown('c', { metaKey: true });
    event.preventDefault();
    act(() => {
      window.dispatchEvent(event);
    });

    expect(fakes.elements.copySelection).not.toHaveBeenCalled();
    expect(menuCommandClaimRegistry.consume('edit.copy')).toBe(true);
  });

  it('does zero-dispatch and avoids false claims when no overlay is open and a key was already consumed', () => {
    renderHook(() => useKeyboardShortcuts());

    const event = keyDown('c', { metaKey: true });
    event.preventDefault();
    act(() => {
      window.dispatchEvent(event);
    });

    expect(fakes.elements.copySelection).not.toHaveBeenCalled();
    expect(menuCommandClaimRegistry.consume('edit.copy')).toBe(false);
  });
});

describe('useKeyboardShortcuts — normal dispatch still claims', () => {
  it('runs the canvas copy when no editable target or overlay claims the key', () => {
    fakes.workbench.state.workbenchMode = 'item-editor';
    renderHook(() => useKeyboardShortcuts());

    const event = keyDown('c', { metaKey: true });
    dispatchOn(document.body, event);

    expect(fakes.elements.copySelection).toHaveBeenCalledTimes(1);
    expect(event.defaultPrevented).toBe(true);
    expect(menuCommandClaimRegistry.consume('edit.copy')).toBe(true);
  });
});

describe('useKeyboardShortcuts — clear all layers', () => {
  it.each(['show', 'item-editor'])('clears all layers on Cmd/Ctrl+Shift+Backspace in %s and claims the menu command', (mode) => {
    fakes.workbench.state.workbenchMode = mode;
    renderHook(() => useKeyboardShortcuts());

    const event = keyDown('Backspace', { metaKey: true, shiftKey: true });
    dispatchOn(document.body, event);

    expect(fakes.clearAllOutput).toHaveBeenCalledTimes(1);
    expect(event.defaultPrevented).toBe(true);
    expect(menuCommandClaimRegistry.consume('playback.clearAllLayers')).toBe(true);
  });

  it('does not clear on plain Backspace (delete) or Cmd+Backspace', () => {
    renderHook(() => useKeyboardShortcuts());

    dispatchOn(document.body, keyDown('Backspace'));
    dispatchOn(document.body, keyDown('Backspace', { metaKey: true }));

    expect(fakes.clearAllOutput).not.toHaveBeenCalled();
  });

  it('leaves the chord to a focused text field but claims the menu command', () => {
    renderHook(() => useKeyboardShortcuts());
    const input = document.createElement('input');
    document.body.appendChild(input);

    dispatchOn(input, keyDown('Backspace', { ctrlKey: true, shiftKey: true }));

    expect(fakes.clearAllOutput).not.toHaveBeenCalled();
    expect(menuCommandClaimRegistry.consume('playback.clearAllLayers')).toBe(true);
  });

  it('is suppressed behind an open overlay', () => {
    fakes.workbench.overlayStack.stack.push('dialog');
    renderHook(() => useKeyboardShortcuts());

    dispatchOn(document.body, keyDown('Backspace', { metaKey: true, shiftKey: true }));

    expect(fakes.clearAllOutput).not.toHaveBeenCalled();
  });
});

describe('useKeyboardShortcuts — group/ungroup', () => {
  beforeEach(() => {
    fakes.workbench.state.workbenchMode = 'item-editor';
    fakes.elements.selectedElementId = 'element-1';
  });

  afterEach(() => {
    fakes.elements.selectedElementId = null;
  });

  it('dispatches groupSelection on Cmd/Ctrl+G with a selection', () => {
    renderHook(() => useKeyboardShortcuts());

    const event = keyDown('g', { metaKey: true });
    dispatchOn(document.body, event);

    expect(fakes.elements.groupSelection).toHaveBeenCalledTimes(1);
    expect(fakes.elements.ungroupSelection).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(true);
  });

  it('dispatches ungroupSelection on Cmd/Ctrl+Shift+G with a selection', () => {
    renderHook(() => useKeyboardShortcuts());

    const event = keyDown('g', { metaKey: true, shiftKey: true });
    dispatchOn(document.body, event);

    expect(fakes.elements.ungroupSelection).toHaveBeenCalledTimes(1);
    expect(fakes.elements.groupSelection).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(true);
  });

  it('does not dispatch groupSelection without a selection', () => {
    fakes.elements.selectedElementId = null;
    renderHook(() => useKeyboardShortcuts());

    const event = keyDown('g', { metaKey: true });
    dispatchOn(document.body, event);

    expect(fakes.elements.groupSelection).not.toHaveBeenCalled();
  });
});

describe.each(['stream', 'settings'])('useKeyboardShortcuts — %s mode', (mode) => {
  beforeEach(() => {
    fakes.workbench.state.workbenchMode = mode;
    fakes.slides.slides = [{ id: 's1' }, { id: 's2' }] as never;
    fakes.slides.currentSlide = { id: 's1' } as never;
    fakes.elements.selectedElementId = 'visible';
    fakes.slides.deleteSlide.mockResolvedValue(undefined);
  });

  afterEach(() => {
    fakes.slides.slides = [];
    fakes.slides.currentSlide = null;
    fakes.elements.selectedElementId = null;
  });

  it('leaves Show navigation, editing and playback shortcuts to the current screen', () => {
    renderHook(() => useKeyboardShortcuts());
    const showActions = {
      take: fakes.slides.takeSlide, next: fakes.slides.goNext, previous: fakes.slides.goPrev,
      jump: fakes.slides.activateSlide, deleteSlide: fakes.slides.deleteSlide,
      deleteSelection: fakes.elements.deleteSelected, nudge: fakes.elements.nudgeSelection,
      undo: fakes.elements.undo, redo: fakes.elements.redo, copy: fakes.elements.copySelection,
      paste: fakes.elements.pasteSelection, undoProject: fakes.cast.undo, redoProject: fakes.cast.redo,
      clearAll: fakes.clearAllOutput,
    };
    for (const event of [
      keyDown('Enter'), keyDown('ArrowRight'), keyDown('ArrowLeft'), keyDown('2'), keyDown('Delete'),
      keyDown('ArrowUp'), keyDown('ArrowDown', { shiftKey: true }), keyDown('z', { metaKey: true }),
      keyDown('z', { metaKey: true, shiftKey: true }), keyDown('c', { metaKey: true }),
      keyDown('v', { metaKey: true }), keyDown('Backspace', { metaKey: true, shiftKey: true }),
    ]) {
      menuCommandClaimRegistry.reset();
      dispatchOn(document.body, event);
      expect(event.defaultPrevented, event.key).toBe(false);
      for (const [action, handler] of Object.entries(showActions)) {
        expect(handler, `${event.key} triggered ${action}`).not.toHaveBeenCalled();
      }
    }
  });

  it.each(['Enter', ' '])('leaves %s on a focused button to its native activation', (key) => {
    const button = document.createElement('button');
    document.body.appendChild(button);
    button.focus();
    renderHook(() => useKeyboardShortcuts());

    const event = keyDown(key);
    dispatchOn(button, event);

    expect(event.defaultPrevented).toBe(false);
    expect(fakes.slides.takeSlide).not.toHaveBeenCalled();
    if (key === 'Enter') expect(menuCommandClaimRegistry.consume('playback.takeSlide')).toBe(true);
  });

  it('claims the parallel native-menu command for the chords that would act on Show, but not plain copy', () => {
    renderHook(() => useKeyboardShortcuts());

    dispatchOn(document.body, keyDown('Enter'));
    dispatchOn(document.body, keyDown('z', { metaKey: true }));
    dispatchOn(document.body, keyDown('c', { metaKey: true }));

    expect(menuCommandClaimRegistry.consume('playback.takeSlide')).toBe(true);
    expect(menuCommandClaimRegistry.consume('edit.undo')).toBe(true);
    expect(menuCommandClaimRegistry.consume('edit.copy')).toBe(false);
  });

  it('still opens the command palette', () => {
    renderHook(() => useKeyboardShortcuts());
    const event = keyDown('k', { metaKey: true });
    dispatchOn(document.body, event);
    expect(fakes.commandPalette.open).toHaveBeenCalledTimes(1);
    expect(event.defaultPrevented).toBe(true);
  });
});

it('still dispatches playback, delete and clear shortcuts in Show', () => {
  fakes.slides.slides = [{ id: 's1' }, { id: 's2' }] as never;
  fakes.slides.currentSlide = { id: 's1' } as never;
  fakes.slides.deleteSlide.mockResolvedValue(undefined);
  try {
    renderHook(() => useKeyboardShortcuts());
    for (const [event, action] of [
      [keyDown('Enter'), fakes.slides.takeSlide],
      [keyDown('ArrowRight'), fakes.slides.goNext],
      [keyDown('ArrowLeft'), fakes.slides.goPrev],
      [keyDown('Delete'), fakes.slides.deleteSlide],
      [keyDown('Backspace', { metaKey: true, shiftKey: true }), fakes.clearAllOutput],
    ] as const) {
      dispatchOn(document.body, event);
      expect(action, event.key).toHaveBeenCalledTimes(1);
    }
  } finally {
    fakes.slides.slides = [];
    fakes.slides.currentSlide = null;
  }
});
