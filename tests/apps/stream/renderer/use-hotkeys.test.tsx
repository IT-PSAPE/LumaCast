import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Toolbar } from '@lumacast/ui';
import { useHotkeys, type UseHotkeysParams } from '../../../../apps/stream/renderer/features/hotkeys/use-hotkeys';
import { defaultTransform } from '../../../../apps/stream/renderer/shared/source-factory';
import { createDefaultProject, type StreamAPI, type StreamProject, type StreamSource } from '../../../../apps/stream/shared/desktop-api';

afterEach(() => cleanup());

function makeSource(overrides: Partial<StreamSource> = {}): StreamSource {
  return {
    id: 'source-1',
    name: 'Source 1',
    kind: 'image',
    visible: true,
    locked: false,
    muted: false,
    volume: 1,
    transform: { x: 30, y: 40, width: 320, height: 240 },
    assetId: 'image-1',
    assetExtension: 'png',
    ...overrides,
  };
}

function makeProject(sources: StreamSource[] = []): StreamProject {
  const project = createDefaultProject('win32');
  const activeScene = project.scenes.find((scene) => scene.id === project.activeSceneId)!;
  activeScene.sources = sources;
  return project;
}

function setup(options: {
  source?: StreamSource;
  sources?: StreamSource[];
  isActivelyRecording?: boolean;
  noSelection?: boolean;
} = {}) {
  const source = options.source ?? makeSource();
  const sources = options.sources ?? [source];
  const project = makeProject(sources);
  const api = {
    setGlobalHotkeys: vi.fn().mockResolvedValue(undefined),
    onGlobalHotkey: vi.fn(() => () => undefined),
  } as unknown as StreamAPI;
  const actions = {
    fitSource: vi.fn(),
    stretchSource: vi.fn(),
    centerSource: vi.fn(),
    nudgeSelectedSources: vi.fn(),
    resizeSelectedSources: vi.fn(),
    removeSelectedSource: vi.fn(),
    undoSceneEdit: vi.fn(),
    updateSource: vi.fn((_sourceId: string, _update: (source: StreamSource) => StreamSource) => undefined),
    startRecording: vi.fn().mockResolvedValue(undefined),
    stopRecording: vi.fn(),
  };
  const params: UseHotkeysParams = {
    api,
    project,
    setProjectValue: vi.fn(),
    setActionError: vi.fn(),
    selectedSource: options.noSelection ? null : source,
    nudgeSelectedSources: actions.nudgeSelectedSources,
    resizeSelectedSources: actions.resizeSelectedSources,
    updateSource: actions.updateSource,
    fitSource: actions.fitSource,
    stretchSource: actions.stretchSource,
    centerSource: actions.centerSource,
    undoSceneEdit: actions.undoSceneEdit,
    redoSceneEdit: vi.fn(),
    pasteSource: vi.fn().mockResolvedValue(undefined),
    removeSelectedSource: actions.removeSelectedSource,
    copySelectedSource: vi.fn(),
    sourceClipboardAvailable: false,
    chooseScene: vi.fn(),
    startRecording: actions.startRecording,
    stopRecording: actions.stopRecording,
    isRecording: vi.fn(() => false),
    isActivelyRecording: vi.fn(() => options.isActivelyRecording ?? false),
    stopStreaming: vi.fn(),
    isStreaming: vi.fn(() => false),
    openStreamDialog: vi.fn(),
    startReplayBuffer: vi.fn().mockResolvedValue(undefined),
    stopReplayBuffer: vi.fn(),
    saveReplay: vi.fn().mockResolvedValue(undefined),
    isReplayBufferActive: vi.fn(() => false),
    openSettings: vi.fn(),
  };
  renderHook(() => useHotkeys(params));
  return { actions, project, source };
}

function pressShortcut(target: Element | Window, code: string, modifiers: Pick<KeyboardEventInit, 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey'>) {
  fireEvent.keyDown(target, { code, key: code.slice(3).toLowerCase(), bubbles: true, ...modifiers });
}

describe('useHotkeys keyboard canvas editing', () => {
  it.each([
    ['ArrowLeft', {}, [-1, 0]],
    ['ArrowRight', {}, [1, 0]],
    ['ArrowUp', { shiftKey: true }, [0, -10]],
    ['ArrowDown', { shiftKey: true }, [0, 10]],
  ] as const)('moves the selected source with %s %j', (code, modifiers, expected) => {
    const { actions } = setup();
    pressShortcut(window, code, modifiers);
    expect(actions.nudgeSelectedSources).toHaveBeenCalledWith(expected[0], expected[1]);
    expect(actions.resizeSelectedSources).not.toHaveBeenCalled();
  });

  it.each([
    ['ArrowRight', {}, [1, 0]],
    ['ArrowLeft', { shiftKey: true }, [-10, 0]],
    ['ArrowDown', {}, [0, 1]],
    ['ArrowUp', { shiftKey: true }, [0, -10]],
  ] as const)('resizes the selected source with Alt+%s %j', (code, modifiers, expected) => {
    const { actions } = setup();
    pressShortcut(window, code, { altKey: true, ...modifiers });
    expect(actions.resizeSelectedSources).toHaveBeenCalledWith(expected[0], expected[1]);
    expect(actions.nudgeSelectedSources).not.toHaveBeenCalled();
  });

  it('does nothing without a selected source', () => {
    const { actions } = setup({ noSelection: true });
    pressShortcut(window, 'ArrowRight', {});
    expect(actions.nudgeSelectedSources).not.toHaveBeenCalled();
  });

  it('removes the selected source with Delete and undoes with Ctrl+Z', () => {
    const { actions } = setup();
    pressShortcut(window, 'Delete', {});
    expect(actions.removeSelectedSource).toHaveBeenCalledOnce();
    pressShortcut(window, 'KeyZ', { ctrlKey: true });
    expect(actions.undoSceneEdit).toHaveBeenCalledOnce();
  });

  it.each(['separator', 'slider', 'tab'])('leaves the arrow keys to a focused %s widget instead of nudging the source', (role) => {
    const { actions } = setup();
    const widget = document.createElement('div');
    widget.setAttribute('role', role);
    widget.tabIndex = 0;
    document.body.append(widget);
    pressShortcut(widget, 'ArrowUp', {});
    pressShortcut(widget, 'ArrowLeft', { altKey: true });
    widget.remove();
    expect(actions.nudgeSelectedSources).not.toHaveBeenCalled();
    expect(actions.resizeSelectedSources).not.toHaveBeenCalled();
  });

  it('lets a focused toolbar own unmodified horizontal arrows and preserves Alt+Arrow resizing', async () => {
    const { actions } = setup();
    render(
      <Toolbar label="Single action">
        <Toolbar.Button>Only action</Toolbar.Button>
      </Toolbar>,
    );
    const button = screen.getByRole('button', { name: 'Only action' });
    button.focus();

    fireEvent.keyDown(button, { key: 'ArrowRight', code: 'ArrowRight' });
    expect(actions.nudgeSelectedSources).not.toHaveBeenCalled();
    expect(actions.resizeSelectedSources).not.toHaveBeenCalled();

    fireEvent.keyDown(button, { key: 'ArrowRight', code: 'ArrowRight', altKey: true });
    expect(actions.resizeSelectedSources).toHaveBeenCalledWith(1, 0);

    fireEvent.keyDown(button, { key: 'ArrowDown', code: 'ArrowDown' });
    expect(actions.nudgeSelectedSources).toHaveBeenCalledWith(0, 1);
  });

  it('does not suppress horizontal source nudging from an unrelated focused button', () => {
    const { actions } = setup();
    render(<button type="button">Unrelated control</button>);
    const button = screen.getByRole('button', { name: 'Unrelated control' });
    button.focus();

    fireEvent.keyDown(button, { key: 'ArrowRight', code: 'ArrowRight' });

    expect(actions.nudgeSelectedSources).toHaveBeenCalledWith(1, 0);
  });

  it('uses the toolbar roving sequence without dispatching its arrows to source transforms', async () => {
    const { actions } = setup();
    render(
      <Toolbar label="Actions">
        <Toolbar.Button>First</Toolbar.Button>
        <Toolbar.Button>Second</Toolbar.Button>
      </Toolbar>,
    );
    const first = screen.getByRole('button', { name: 'First' });
    const second = screen.getByRole('button', { name: 'Second' });
    first.focus();

    fireEvent.keyDown(first, { key: 'ArrowRight', code: 'ArrowRight' });
    await act(async () => {});

    expect(second).toHaveFocus();
    expect(actions.nudgeSelectedSources).not.toHaveBeenCalled();
  });

  it('does not move the source while typing in an input', () => {
    const { actions } = setup();
    const input = document.createElement('input');
    document.body.append(input);
    pressShortcut(input, 'ArrowRight', {});
    pressShortcut(input, 'Delete', {});
    input.remove();
    expect(actions.nudgeSelectedSources).not.toHaveBeenCalled();
    expect(actions.removeSelectedSource).not.toHaveBeenCalled();
  });
});

describe('useHotkeys source transforms', () => {
  it.each([
    ['Ctrl+F', 'KeyF', { ctrlKey: true }, 'fit'],
    ['Cmd+F', 'KeyF', { metaKey: true }, 'fit'],
    ['Ctrl+S', 'KeyS', { ctrlKey: true }, 'stretch'],
    ['Cmd+S', 'KeyS', { metaKey: true }, 'stretch'],
    ['Ctrl+D', 'KeyD', { ctrlKey: true }, 'center'],
    ['Cmd+D', 'KeyD', { metaKey: true }, 'center'],
  ] as const)('dispatches %s to the matching transform action', (_label, code, modifiers, action) => {
    const { actions } = setup();

    pressShortcut(window, code, modifiers);

    expect(actions[`${action}Source` as 'fitSource' | 'stretchSource' | 'centerSource']).toHaveBeenCalledOnce();
    expect(actions.fitSource).toHaveBeenCalledTimes(action === 'fit' ? 1 : 0);
    expect(actions.stretchSource).toHaveBeenCalledTimes(action === 'stretch' ? 1 : 0);
    expect(actions.centerSource).toHaveBeenCalledTimes(action === 'center' ? 1 : 0);
  });

  it.each([
    ['Ctrl+R', { ctrlKey: true }],
    ['Cmd+R', { metaKey: true }],
  ] as const)('resets the selected source transform with %s', (_label, modifiers) => {
    const { actions, project, source } = setup();

    pressShortcut(window, 'KeyR', modifiers);

    expect(actions.updateSource).toHaveBeenCalledOnce();
    const [sourceId, update] = actions.updateSource.mock.calls[0]!;
    expect(sourceId).toBe(source.id);
    expect(update(source).transform).toEqual(defaultTransform(source.kind, project.output, source.mediaKind));
  });

  it('does not reset a source after Ctrl+Shift+R starts recording', () => {
    const { actions } = setup();

    pressShortcut(window, 'KeyR', { ctrlKey: true, shiftKey: true });

    expect(actions.startRecording).toHaveBeenCalledOnce();
    expect(actions.stopRecording).not.toHaveBeenCalled();
    expect(actions.updateSource).not.toHaveBeenCalled();
  });

  it('toggles recording without resetting when Ctrl+Shift+R is pressed during an active recording', () => {
    const { actions } = setup({ isActivelyRecording: true });

    pressShortcut(window, 'KeyR', { ctrlKey: true, shiftKey: true });

    expect(actions.stopRecording).toHaveBeenCalledOnce();
    expect(actions.startRecording).not.toHaveBeenCalled();
    expect(actions.updateSource).not.toHaveBeenCalled();
  });

  it.each([
    ['locked source', makeSource({ locked: true }), [makeSource({ locked: true })]],
    ['unsupported audio source', makeSource({ kind: 'microphone' }), [makeSource({ kind: 'microphone' })]],
  ])('ignores transform shortcuts for an %s', (_label, selectedSource, sources) => {
    const { actions } = setup({ source: selectedSource, sources });

    pressShortcut(window, 'KeyF', { ctrlKey: true });
    pressShortcut(window, 'KeyD', { ctrlKey: true });
    pressShortcut(window, 'KeyR', { ctrlKey: true });
    pressShortcut(window, 'KeyS', { ctrlKey: true });

    expect(actions.fitSource).not.toHaveBeenCalled();
    expect(actions.centerSource).not.toHaveBeenCalled();
    expect(actions.updateSource).not.toHaveBeenCalled();
    expect(actions.stretchSource).not.toHaveBeenCalled();
  });

  it('ignores transform shortcuts for a source inside a locked group', () => {
    const selectedSource = makeSource({ id: 'child' });
    const lockedGroup: StreamSource = {
      ...makeSource({ id: 'group', kind: 'group', locked: true }),
      children: [selectedSource],
    };
    const { actions } = setup({ source: selectedSource, sources: [lockedGroup] });

    pressShortcut(window, 'KeyF', { ctrlKey: true });
    pressShortcut(window, 'KeyD', { ctrlKey: true });
    pressShortcut(window, 'KeyR', { ctrlKey: true });
    pressShortcut(window, 'KeyS', { ctrlKey: true });

    expect(actions.fitSource).not.toHaveBeenCalled();
    expect(actions.centerSource).not.toHaveBeenCalled();
    expect(actions.updateSource).not.toHaveBeenCalled();
    expect(actions.stretchSource).not.toHaveBeenCalled();
  });
});

describe('useHotkeys focus guards', () => {
  it.each(['input', 'textarea'] as const)('does not intercept shortcuts while a %s is focused', (tagName) => {
    const { actions } = setup();
    const target = document.createElement(tagName);
    document.body.appendChild(target);
    target.focus();

    pressShortcut(target, 'KeyF', { ctrlKey: true });

    expect(actions.fitSource).not.toHaveBeenCalled();
  });

  it('does not intercept shortcuts while contentEditable is focused', () => {
    const { actions } = setup();
    const target = document.createElement('div');
    target.setAttribute('contenteditable', 'true');
    Object.defineProperty(target, 'isContentEditable', { value: true });
    document.body.appendChild(target);
    target.focus();

    pressShortcut(target, 'KeyF', { ctrlKey: true });

    expect(actions.fitSource).not.toHaveBeenCalled();
  });

  it('does not intercept shortcuts while a dialog has focus', () => {
    const { actions } = setup();
    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    const button = document.createElement('button');
    dialog.appendChild(button);
    document.body.appendChild(dialog);
    button.focus();

    pressShortcut(button, 'KeyF', { ctrlKey: true });

    expect(actions.fitSource).not.toHaveBeenCalled();
  });

  it('does not intercept shortcuts while a menu is open', () => {
    const { actions } = setup();
    const menu = document.createElement('div');
    menu.setAttribute('role', 'menu');
    document.body.appendChild(menu);

    pressShortcut(window, 'KeyF', { ctrlKey: true });

    expect(actions.fitSource).not.toHaveBeenCalled();
  });
});
