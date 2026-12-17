import { act, cleanup, render, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FileDropOverlay } from '../../../../packages/stream-studio/src/features/sources/file-drop-overlay';
import { useFileDrop } from '../../../../packages/stream-studio/src/features/sources/use-file-drop';

afterEach(cleanup);

function dragEvent(type: string, dataTransfer: { types: string[]; files: File[]; dropEffect: string }) {
  const event = new Event(type, { bubbles: true, cancelable: true }) as Event & { dataTransfer: typeof dataTransfer };
  Object.defineProperty(event, 'dataTransfer', { value: dataTransfer });
  return event;
}

describe('Stream file-drop target', () => {
  it('captures the active scene and workspace when a file batch is dropped', () => {
    const onDropFiles = vi.fn();
    const target = { sceneId: 'scene-a', workspaceKey: 'collection-a:profile-a' };
    const { result } = renderHook(() => useFileDrop({ target, onDropFiles }));
    const file = new File(['image'], 'photo.png', { type: 'image/png' });
    const dataTransfer = { types: ['Files'], files: [file], dropEffect: 'none' };
    const enter = dragEvent('dragenter', dataTransfer);
    const drop = dragEvent('drop', dataTransfer);

    act(() => result.current.onDragEnter(enter as never));
    expect(result.current.isDragActive).toBe(true);
    act(() => result.current.onDrop(drop as never));

    expect(enter.defaultPrevented).toBe(true);
    expect(drop.defaultPrevented).toBe(true);
    expect(result.current.isDragActive).toBe(false);
    expect(onDropFiles).toHaveBeenCalledWith([file], target);
  });

  it('does not hijack ordinary text drag-and-drop', () => {
    const onDropFiles = vi.fn();
    const { result } = renderHook(() => useFileDrop({ target: { sceneId: 'scene-a', workspaceKey: 'key' }, onDropFiles }));
    const event = dragEvent('drop', { types: ['text/plain'], files: [], dropEffect: 'none' });
    act(() => result.current.onDrop(event as never));
    expect(event.defaultPrevented).toBe(false);
    expect(onDropFiles).not.toHaveBeenCalled();
  });

  it('keeps the active indicator until the final nested drag-leave', () => {
    const { result } = renderHook(() => useFileDrop({ target: { sceneId: 'scene-a', workspaceKey: 'key' }, onDropFiles: vi.fn() }));
    const dataTransfer = { types: ['Files'], files: [], dropEffect: 'none' };
    act(() => result.current.onDragEnter(dragEvent('dragenter', dataTransfer) as never));
    act(() => result.current.onDragEnter(dragEvent('dragenter', dataTransfer) as never));
    act(() => result.current.onDragLeave(dragEvent('dragleave', dataTransfer) as never));
    expect(result.current.isDragActive).toBe(true);
    act(() => result.current.onDragLeave(dragEvent('dragleave', dataTransfer) as never));
    expect(result.current.isDragActive).toBe(false);
  });

  it('shows the current scene name in the drop overlay', () => {
    const { getByTestId, getByText } = render(<FileDropOverlay sceneName="Opening Scene" />);
    expect(getByTestId('file-drop-overlay')).toBeTruthy();
    expect(getByTestId('file-drop-scene-name').textContent).toBe('Adding to Opening Scene');
    expect(getByText('Drop files to add sources')).toBeTruthy();
  });
});
