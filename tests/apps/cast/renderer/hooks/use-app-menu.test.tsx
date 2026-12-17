import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import { menuCommandClaimRegistry, type AppMenuCommandId } from '@lumacast/commands';
import { resetMenuCommandKeydownHistory } from '../../../../../apps/cast/renderer/utils/menu-editable';

const fakes = vi.hoisted(() => ({
  cast: { canUndo: false, canRedo: false, undo: vi.fn(), redo: vi.fn(), setStatusText: vi.fn() },
  ndi: {
    state: { outputState: { audience: false, stage: false } },
    actions: { setOutputEnabled: vi.fn() },
  },
  navigation: {
    currentPlaylistId: null,
    currentItem: null,
    currentItemRef: null,
    createPresentation: vi.fn(),
    createPlaylist: vi.fn(),
    createSeparator: vi.fn(),
  },
  slides: {
    currentSlide: null,
    slides: [] as unknown[],
    currentSlideIndex: 0,
    createSlide: vi.fn(),
    deleteSlide: vi.fn(),
    takeSlide: vi.fn(),
    goPrev: vi.fn(),
    goNext: vi.fn(),
  },
  elements: {
    selectedElementIds: [] as string[],
    selectedElementId: null as string | null,
    undo: vi.fn(),
    redo: vi.fn(),
    cutSelection: vi.fn(),
    copySelection: vi.fn(),
    pasteSelection: vi.fn(),
    duplicateSelection: vi.fn(),
    deleteSelected: vi.fn(),
    clearSelection: vi.fn(),
  },
  workbench: {
    state: { workbenchMode: 'item-editor' },
    actions: { setWorkbenchMode: vi.fn() },
    overlayStack: {
      rootElement: null,
      stack: [] as string[],
      baseZIndex: 1,
      register: vi.fn(),
      unregister: vi.fn(),
    },
  },
  lyricEditor: { open: vi.fn(), openNew: vi.fn(), close: vi.fn() },
  deckBrowser: {
    slideBrowserMode: 'grid',
    setSlideBrowserMode: vi.fn(),
  },
  projectContent: { presentations: [], lyrics: [] } as {
    presentations: unknown[];
    lyrics: unknown[];
  },
  commandPalette: { open: vi.fn() },
  clearAllOutput: vi.fn(),
  hasClipboard: false,
}));

vi.mock('../../../../../apps/cast/renderer/contexts/app-context', () => ({
  useCast: () => fakes.cast,
  useNdi: () => fakes.ndi,
  useNdiOutputStatus: () => ({
    audience: { kind: fakes.ndi.state.outputState.audience ? 'ready' : 'off' },
    stage: { kind: fakes.ndi.state.outputState.stage ? 'ready' : 'off' },
  }),
}));
vi.mock('../../../../../apps/cast/renderer/contexts/app-store', () => ({
  useAppStore: { getState: () => ({
    ndiOutputState: fakes.ndi.state.outputState,
    setNdiOutputEnabled: async (name: string, enabled: boolean) => {
      fakes.ndi.actions.setOutputEnabled(name, enabled);
      fakes.ndi.state.outputState = { ...fakes.ndi.state.outputState, [name]: enabled };
    },
  }) },
}));
vi.mock('../../../../../apps/cast/renderer/contexts/canvas/canvas-context', () => ({
  useElements: () => fakes.elements,
}));
vi.mock('../../../../../apps/cast/renderer/contexts/navigation-context', () => ({
  useNavigation: () => fakes.navigation,
}));
vi.mock('../../../../../apps/cast/renderer/contexts/use-project-content', () => ({
  useProjectContent: () => fakes.projectContent,
}));
vi.mock('../../../../../apps/cast/renderer/contexts/slide-context', () => ({
  useSlides: () => fakes.slides,
}));
vi.mock('../../../../../apps/cast/renderer/contexts/workbench-context', () => ({
  useWorkbench: () => fakes.workbench,
}));
vi.mock('../../../../../apps/cast/renderer/contexts/element/use-element-history', () => ({
  hasClipboardContent: () => fakes.hasClipboard,
}));
vi.mock('../../../../../apps/cast/renderer/contexts/command-palette-context', () => ({
  useCommandPalette: () => fakes.commandPalette,
}));
vi.mock('../../../../../apps/cast/renderer/features/items/deck-browser-context', () => ({
  useDeckBrowser: () => fakes.deckBrowser,
}));
vi.mock('../../../../../apps/cast/renderer/features/items/lyric-editor', () => ({
  useLyricEditor: () => fakes.lyricEditor,
}));
vi.mock('../../../../../apps/cast/renderer/hooks/use-clear-all-output', () => ({
  useClearAllOutput: () => fakes.clearAllOutput,
}));

import { useAppMenu } from '../../../../../apps/cast/renderer/application/use-app-menu';
import { useKeyboardShortcuts } from '../../../../../apps/cast/renderer/application/use-keyboard-shortcuts';
import { useOutputChannelsStore } from '../../../../../apps/cast/renderer/contexts/output-channels';

const execCommandMock = vi.fn();
let menuHandler: ((commandId: AppMenuCommandId) => Promise<void>) | null = null;
let readClipboardText: ReturnType<typeof vi.fn>;

function setCastApi(): void {
  (window as unknown as { castApi: Record<string, unknown> }).castApi = {
    updateAppMenuState: vi.fn(),
    onAppMenuCommand: vi.fn((callback: (commandId: AppMenuCommandId) => Promise<void>) => {
      menuHandler = callback;
      return () => undefined;
    }),
    readClipboardText,
    chooseBundleExportPath: vi.fn(),
    exportBundle: vi.fn(),
  } as unknown as Record<string, unknown>;
}

async function fireMenu(commandId: AppMenuCommandId): Promise<void> {
  const handler = menuHandler;
  if (!handler) throw new Error('menu handler not registered');
  await act(async () => {
    await handler(commandId);
  });
}

function focusInput(value = '', selection?: [number, number]): HTMLInputElement {
  const input = document.createElement('input');
  input.value = value;
  document.body.appendChild(input);
  input.focus();
  if (selection) input.setSelectionRange(selection[0], selection[1]);
  return input;
}

beforeEach(() => {
  fakes.ndi.state.outputState = { audience: false, stage: false };
  execCommandMock.mockReset();
  execCommandMock.mockReturnValue(false);
  Object.defineProperty(document, 'execCommand', {
    value: execCommandMock,
    configurable: true,
    writable: true,
  });
  readClipboardText = vi.fn().mockResolvedValue('');
  menuHandler = null;
  setCastApi();
  renderHook(() => useAppMenu());
  fakes.workbench.state.workbenchMode = 'item-editor';
  fakes.workbench.overlayStack.stack.length = 0;
  fakes.elements.selectedElementIds = [];
  fakes.elements.selectedElementId = null;
  menuCommandClaimRegistry.reset();
  resetMenuCommandKeydownHistory();
});

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
  vi.clearAllMocks();
  Reflect.deleteProperty(document, 'execCommand');
  menuCommandClaimRegistry.reset();
  resetMenuCommandKeydownHistory();
});

describe('useAppMenu — playback.clearAllLayers', () => {
  it('runs the shared clear-all output action from the Playback menu', async () => {
    document.body.focus();
    await fireMenu('playback.clearAllLayers');
    expect(fakes.clearAllOutput).toHaveBeenCalledTimes(1);
  });
});

describe('useAppMenu — output commands', () => {
  it('turns the Audience and Stage channels on and off, wherever they are sent', async () => {
    const before = useOutputChannelsStore.getState();
    try {
      await fireMenu('playback.toggleStageOutput');
      expect(fakes.ndi.actions.setOutputEnabled).toHaveBeenCalledWith('stage', true);

      useOutputChannelsStore.setState({
        channels: before.channels.map((channel) => (channel.id === 'audience' ? { ...channel, destination: { kind: 'stream' as const } } : channel)),
      });
      fakes.ndi.actions.setOutputEnabled.mockClear();
      await fireMenu('playback.toggleAudienceOutput');
      expect(useOutputChannelsStore.getState().activeIds.has('audience')).toBe(true);
      expect(fakes.ndi.actions.setOutputEnabled).not.toHaveBeenCalled();
    } finally {
      useOutputChannelsStore.setState(before, true);
      sessionStorage.clear();
    }
  });
});

describe('useAppMenu — menu state reports editable focus', () => {
  function lastMenuState(): Record<string, unknown> {
    const calls = (window.castApi.updateAppMenuState as unknown as { mock: { calls: unknown[][] } }).mock.calls;
    return calls[calls.length - 1][0] as Record<string, unknown>;
  }

  it('flags hasEditableFocus while a text field has focus, and clears it on blur', async () => {
    await act(async () => {
      const input = focusInput('hello');
      input.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    });
    expect(lastMenuState().hasEditableFocus).toBe(true);
    expect(lastMenuState().canPaste).toBe(true);

    await act(async () => {
      (document.activeElement as HTMLElement | null)?.blur();
      document.body.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    });
    expect(lastMenuState().hasEditableFocus).toBe(false);
  });
});

describe('useAppMenu — editable focus owns edit commands', () => {
  it('owns delete when native execCommand fails: no canvas or slide delete', async () => {
    fakes.elements.selectedElementId = 'e1';
    (fakes.slides as { currentSlide: unknown }).currentSlide = { id: 's1' };
    focusInput('hello');
    await fireMenu('edit.delete');
    expect(execCommandMock).toHaveBeenCalledWith('delete', false, undefined);
    expect(fakes.elements.deleteSelected).not.toHaveBeenCalled();
    expect(fakes.slides.deleteSlide).not.toHaveBeenCalled();
    (fakes.slides as { currentSlide: unknown }).currentSlide = null;
  });

  it('owns undo when native execCommand fails: no canvas or global undo', async () => {
    focusInput('hello');
    await fireMenu('edit.undo');
    expect(fakes.elements.undo).not.toHaveBeenCalled();
    expect(fakes.cast.undo).not.toHaveBeenCalled();
  });

  it('owns canvas undo in edit workbench when native execCommand fails', async () => {
    focusInput('hello');
    await fireMenu('edit.undo');
    expect(fakes.elements.undo).not.toHaveBeenCalled();
  });

  it('owns cut when native execCommand fails: no canvas cut', async () => {
    focusInput('hello', [0, 5]);
    await fireMenu('edit.cut');
    expect(execCommandMock).toHaveBeenCalledWith('cut', false, undefined);
    expect(fakes.elements.cutSelection).not.toHaveBeenCalled();
  });

  it('still deletes canvas elements when no editable target is focused', async () => {
    fakes.elements.selectedElementId = 'e1';
    document.body.focus();
    await fireMenu('edit.delete');
    expect(fakes.elements.deleteSelected).toHaveBeenCalledTimes(1);
  });

  it('still pastes canvas elements when no editable target is focused', async () => {
    document.body.focus();
    await fireMenu('edit.paste');
    expect(readClipboardText).not.toHaveBeenCalled();
    expect(fakes.elements.pasteSelection).toHaveBeenCalledTimes(1);
  });
});

describe('useAppMenu — editable paste fallback', () => {
  it('reads the clipboard and inserts at the caret when native paste fails', async () => {
    readClipboardText.mockResolvedValue('XY');
    const input = focusInput('a-c', [1, 2]);
    await fireMenu('edit.paste');
    expect(execCommandMock).toHaveBeenCalledWith('paste', false, undefined);
    expect(readClipboardText).toHaveBeenCalledTimes(1);
    expect(input.value).toBe('aXYc');
    expect(fakes.elements.pasteSelection).not.toHaveBeenCalled();
  });

  it('inserts nothing anywhere when focus changes during the async clipboard read', async () => {
    let resolveClipboard!: (text: string) => void;
    readClipboardText.mockImplementation(() => new Promise<string>((resolve) => {
      resolveClipboard = resolve;
    }));
    const first = focusInput('ab', [1, 1]);
    const second = document.createElement('input');
    second.value = 'cd';
    document.body.appendChild(second);
    let pending: Promise<void> | undefined;
    act(() => {
      pending = menuHandler!('edit.paste');
    });
    second.focus();
    second.setSelectionRange(1, 1);
    resolveClipboard('X');
    await act(async () => {
      await pending;
    });
    expect(first.value).toBe('ab');
    expect(second.value).toBe('cd');
    expect(fakes.elements.pasteSelection).not.toHaveBeenCalled();
  });

  it('does nothing on clipboard errors', async () => {
    readClipboardText.mockRejectedValue(new Error('denied'));
    const input = focusInput('ab');
    await fireMenu('edit.paste');
    expect(input.value).toBe('ab');
    expect(fakes.elements.pasteSelection).not.toHaveBeenCalled();
  });
});

describe('useAppMenu — readonly fields', () => {
  it('swallows paste on a readonly input without reading the clipboard or touching canvas', async () => {
    const input = document.createElement('input');
    input.readOnly = true;
    input.value = 'ab';
    document.body.appendChild(input);
    input.focus();
    await fireMenu('edit.paste');
    expect(readClipboardText).not.toHaveBeenCalled();
    expect(input.value).toBe('ab');
    expect(fakes.elements.pasteSelection).not.toHaveBeenCalled();
  });

  it('swallows delete on a readonly input without touching canvas', async () => {
    fakes.elements.selectedElementId = 'e1';
    const input = document.createElement('input');
    input.readOnly = true;
    document.body.appendChild(input);
    input.focus();
    await fireMenu('edit.delete');
    expect(execCommandMock).not.toHaveBeenCalledWith('delete', false, undefined);
    expect(fakes.elements.deleteSelected).not.toHaveBeenCalled();
  });
});

describe('useAppMenu — modal overlay scope', () => {
  beforeEach(() => {
    fakes.workbench.overlayStack.stack.push('some-dialog');
    // Re-mount so the hook observes the open overlay.
    renderHook(() => useAppMenu());
  });

  it('blocks canvas duplicate and global undo with no editable target', async () => {
    document.body.focus();
    await fireMenu('edit.duplicate');
    await fireMenu('edit.undo');
    expect(fakes.elements.duplicateSelection).not.toHaveBeenCalled();
    expect(fakes.elements.undo).not.toHaveBeenCalled();
    expect(fakes.cast.undo).not.toHaveBeenCalled();
  });

  it('blocks element copy when nothing is selected behind the modal', async () => {
    const selection = document.getSelection();
    selection?.removeAllRanges();
    document.body.focus();
    await fireMenu('edit.copy');
    expect(fakes.elements.copySelection).not.toHaveBeenCalled();
  });

  it('blocks playback commands behind the modal', async () => {
    document.body.focus();
    await fireMenu('playback.takeSlide');
    await fireMenu('playback.nextSlide');
    await fireMenu('playback.clearAllLayers');
    expect(fakes.slides.takeSlide).not.toHaveBeenCalled();
    expect(fakes.slides.goNext).not.toHaveBeenCalled();
    expect(fakes.clearAllOutput).not.toHaveBeenCalled();
  });

  it('still runs text edits on a focused text field inside the modal', async () => {
    readClipboardText.mockResolvedValue('XY');
    const input = focusInput('a-c', [1, 2]);
    await fireMenu('edit.paste');
    expect(input.value).toBe('aXYc');
    expect(fakes.elements.pasteSelection).not.toHaveBeenCalled();
  });

  it('opens the lyric editor for File > New Lyric without creating anything', async () => {
    document.body.focus();
    await fireMenu('file.newLyric');
    expect(fakes.lyricEditor.openNew).toHaveBeenCalledTimes(1);
  });

  it('does not block file or settings commands', async () => {
    document.body.focus();
    await fireMenu('file.newSlide');
    await fireMenu('app.openSettings');
    expect(fakes.slides.createSlide).toHaveBeenCalledTimes(1);
    expect(fakes.workbench.actions.setWorkbenchMode).toHaveBeenCalledWith('settings');
  });
});

describe('useAppMenu — scope-ignored regions', () => {
  it('blocks canvas delete and playback behind data-shortcuts-scope="ignore"', async () => {
    fakes.elements.selectedElementId = 'e1';
    const scope = document.createElement('div');
    scope.setAttribute('data-shortcuts-scope', 'ignore');
    const button = document.createElement('button');
    scope.appendChild(button);
    document.body.appendChild(scope);
    button.focus();
    await fireMenu('edit.delete');
    await fireMenu('playback.nextSlide');
    expect(fakes.elements.deleteSelected).not.toHaveBeenCalled();
    expect(fakes.slides.goNext).not.toHaveBeenCalled();
  });
});

describe('useAppMenu — stale menu claims', () => {
  it('honors an explicit click when the claim has no matching recent keydown', async () => {
    menuCommandClaimRegistry.claim('edit.copy');
    document.body.focus();
    await fireMenu('edit.copy');
    expect(fakes.elements.copySelection).toHaveBeenCalledTimes(1);
  });

  it('still drops the duplicate menu echo right after its keyboard chord', async () => {
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'c',
        metaKey: true,
        bubbles: true,
        cancelable: true,
      }));
    });
    menuCommandClaimRegistry.claim('edit.copy');
    document.body.focus();
    await fireMenu('edit.copy');
    expect(fakes.elements.copySelection).not.toHaveBeenCalled();
  });
});

describe.each(['stream', 'settings'])('useAppMenu — %s mode', (mode) => {
  function lastMenuState(): Record<string, unknown> {
    const calls = (window.castApi.updateAppMenuState as unknown as { mock: { calls: unknown[][] } }).mock.calls;
    return calls[calls.length - 1][0] as Record<string, unknown>;
  }

  beforeEach(() => {
    fakes.workbench.state.workbenchMode = mode;
    fakes.cast.canUndo = true;
    fakes.cast.canRedo = true;
    (fakes.slides as { currentSlide: unknown }).currentSlide = { id: 's1' };
    fakes.slides.slides = [{ id: 's1' }, { id: 's2' }, { id: 's3' }];
    fakes.slides.currentSlideIndex = 1;
    fakes.elements.selectedElementIds = ['e1'];
    fakes.elements.selectedElementId = 'e1';
    // Re-mount so the hook observes the mode.
    renderHook(() => useAppMenu());
  });

  afterEach(() => {
    fakes.cast.canUndo = false;
    fakes.cast.canRedo = false;
    (fakes.slides as { currentSlide: unknown }).currentSlide = null;
    fakes.slides.slides = [];
    fakes.slides.currentSlideIndex = 0;
  });

  it('reports the mode and disables every command that would act on Show\'s slides', () => {
    expect(lastMenuState()).toMatchObject({
      workbenchMode: mode,
      canUndo: false,
      canRedo: false,
      canCut: false,
      canPaste: false,
      canDuplicate: false,
      canDelete: false,
      canClearSelection: false,
      canTakeSlide: false,
      canGoToPreviousSlide: false,
      canGoToNextSlide: false,
    });
  });

  it('ignores native Show commands while this screen owns the menu', async () => {
    document.body.focus();
    const showActions = {
      take: fakes.slides.takeSlide, previous: fakes.slides.goPrev, next: fakes.slides.goNext,
      deleteSlide: fakes.slides.deleteSlide, clearAll: fakes.clearAllOutput,
      undoProject: fakes.cast.undo, redoProject: fakes.cast.redo, undo: fakes.elements.undo,
      redo: fakes.elements.redo, cut: fakes.elements.cutSelection, copy: fakes.elements.copySelection,
      paste: fakes.elements.pasteSelection, duplicate: fakes.elements.duplicateSelection,
      deleteSelection: fakes.elements.deleteSelected, clearSelection: fakes.elements.clearSelection,
    };
    for (const commandId of [
      'playback.takeSlide', 'playback.previousSlide', 'playback.nextSlide', 'playback.clearAllLayers',
      'edit.undo', 'edit.redo', 'edit.cut', 'edit.copy', 'edit.paste', 'edit.duplicate', 'edit.delete', 'edit.clearSelection',
    ] as const) {
      await fireMenu(commandId);
      for (const [action, handler] of Object.entries(showActions)) {
        expect(handler, `${commandId} triggered ${action}`).not.toHaveBeenCalled();
      }
    }
  });

  it('still copies plain selected text', async () => {
    document.body.focus();
    execCommandMock.mockReturnValue(true);
    await fireMenu('edit.copy');
    expect(execCommandMock).toHaveBeenCalledWith('copy', false, undefined);
  });

  it.each(['Enter', ' '])('leaves %s on a button unprevented and ignores a native Take echo', async (key) => {
    const button = document.createElement('button');
    document.body.appendChild(button);
    button.focus();
    renderHook(() => useKeyboardShortcuts());
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
    act(() => { button.dispatchEvent(event); });

    await fireMenu('playback.takeSlide');
    expect(event.defaultPrevented).toBe(false);
    expect(fakes.slides.takeSlide).not.toHaveBeenCalled();
  });

  it('blocks playback even when a non-text input has focus', async () => {
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    document.body.appendChild(checkbox);
    checkbox.focus();
    await fireMenu('playback.takeSlide');
    await fireMenu('playback.nextSlide');
    await fireMenu('edit.clearSelection');
    expect(fakes.slides.takeSlide).not.toHaveBeenCalled();
    expect(fakes.slides.goNext).not.toHaveBeenCalled();
    expect(fakes.elements.clearSelection).not.toHaveBeenCalled();
  });

  it('leaves text editing in a focused field alone', async () => {
    readClipboardText.mockResolvedValue('XY');
    const input = focusInput('a-c', [1, 2]);
    await fireMenu('edit.paste');
    expect(input.value).toBe('aXYc');
    expect(fakes.elements.pasteSelection).not.toHaveBeenCalled();
  });

  it('switches to Stream from the View menu and keeps view and settings commands working', async () => {
    document.body.focus();
    await fireMenu('view.mode.stream');
    expect(fakes.workbench.actions.setWorkbenchMode).toHaveBeenCalledWith('stream');
    await fireMenu('view.mode.show');
    expect(fakes.workbench.actions.setWorkbenchMode).toHaveBeenCalledWith('show');
    await fireMenu('view.openCommandPalette');
    expect(fakes.commandPalette.open).toHaveBeenCalledTimes(1);
    await fireMenu('app.openSettings');
    expect(fakes.workbench.actions.setWorkbenchMode).toHaveBeenCalledWith('settings');
  });
});
