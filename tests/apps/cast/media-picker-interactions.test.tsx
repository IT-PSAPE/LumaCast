// @vitest-environment jsdom
import { useState } from 'react';
import { act, cleanup, configure, fireEvent, getConfig, render, screen, waitFor, within } from '@testing-library/react';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MediaAsset } from '@lumacast/composition';
import { MediaPickerDialog } from '@renderer/components/overlays/media-picker-dialog';
import { UploadMediaDialog } from '@renderer/components/overlays/upload-media-dialog';
import { PlaylistIconPicker } from '@renderer/components/overlays/playlist-icon-picker';

vi.mock('@renderer/contexts/app-context', () => ({
  useCast: () => ({ applyPatchLocally: vi.fn() }),
}));

const initialAsyncTimeout = getConfig().asyncUtilTimeout;
configure({ asyncUtilTimeout: 5000 });
afterAll(() => configure({ asyncUtilTimeout: initialAsyncTimeout }));

class Observer {
  observe() {}
  unobserve() {}
  disconnect() {}
}

function asset(id: string, type: MediaAsset['type']): MediaAsset {
  return {
    id, name: id, type, src: `cast-media://${id}`, thumbnailSrc: `thumb:${id}`,
    width: 1920, height: 1080, duration: null, codec: null, order: 0,
    createdAt: '2026-01-01', updatedAt: '2026-01-01',
  };
}

function deferred() {
  let resolve!: () => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<void>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

beforeEach(() => {
  vi.stubGlobal('IntersectionObserver', Observer);
  vi.stubGlobal('ResizeObserver', Observer);
  Object.defineProperty(HTMLElement.prototype, 'getAnimations', { configurable: true, value: () => [] });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(HTMLElement.prototype, 'getAnimations');
});

describe('media picker', { timeout: 30000 }, () => {
  it('filters by kind, toggles selections, and confirms in project order', async () => {
    const first = asset('First', 'image');
    const second = asset('Second', 'image');
    const video = asset('Clip', 'video');
    const confirm = vi.fn();
    const close = vi.fn();
    const view = render(<MediaPickerDialog assets={[first, video, second]} kind="image" onConfirm={confirm} onClose={close} onImportAssets={vi.fn()} />);
    const dialog = await screen.findByRole('dialog', { name: 'Add Image Element' });
    expect(within(dialog).queryByRole('button', { name: 'Clip' })).toBeNull();
    expect(within(dialog).getByRole('button', { name: 'Add' }).hasAttribute('disabled')).toBe(true);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Second' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'First' }));
    expect(within(dialog).getByText('2 selected')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'First' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'First' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add (2)' }));
    expect(confirm).toHaveBeenCalledWith([first, second]);
    view.rerender(<MediaPickerDialog assets={[first, video, second]} kind="video" onConfirm={confirm} onClose={close} onImportAssets={vi.fn()} />);
    const videoDialog = await screen.findByRole('dialog', { name: 'Add Video Element' });
    expect(within(videoDialog).getByRole('button', { name: 'Add' }).hasAttribute('disabled')).toBe(true);
    fireEvent.click(within(videoDialog).getByRole('button', { name: 'Cancel' }));
    expect(close).toHaveBeenCalledOnce();
  });

  it('opens the nested uploader and selects only what it imported, while retaining existing selection', async () => {
    const first = asset('First', 'image');
    const fromSomeoneElse = asset('From someone else', 'image');
    const imported = asset('Imported', 'image');
    const confirm = vi.fn();
    const importAssets = vi.fn();
    function Picker() {
      const [assets, setAssets] = useState([first]);
      return <MediaPickerDialog assets={assets} kind="image" onConfirm={confirm} onClose={() => {}} onImportAssets={async (files, kind) => {
        importAssets(files, kind);
        setAssets([first, fromSomeoneElse, imported]);
        return [imported.id];
      }} />;
    }
    render(<Picker />);
    const picker = await screen.findByRole('dialog', { name: 'Add Image Element' });
    fireEvent.click(within(picker).getByRole('button', { name: 'First' }));
    fireEvent.click(within(picker).getByRole('button', { name: 'Upload' }));
    const uploader = await screen.findByRole('dialog', { name: 'Upload Images' });
    const input = uploader.querySelector('input[type=file]') as HTMLInputElement;
    expect(input.accept).toContain('.png');
    expect(input.multiple).toBe(true);
    const files = [new File(['image'], 'photo.png', { type: 'image/png' })];
    fireEvent.change(input, { target: { files } });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Upload Images' })).toBeNull());
    expect(importAssets).toHaveBeenCalledWith(files, 'image');
    const restored = screen.getByRole('dialog', { name: 'Add Image Element' });
    expect(within(restored).getByText('2 selected')).toBeTruthy();
    fireEvent.click(within(restored).getByRole('button', { name: 'Add (2)' }));
    expect(confirm).toHaveBeenCalledWith([first, imported]);
  });

  it('shows an empty video state and permits cancelling upload', async () => {
    const close = vi.fn();
    render(<MediaPickerDialog assets={[asset('Photo', 'image')]} kind="video" onConfirm={vi.fn()} onClose={close} onImportAssets={vi.fn()} />);
    const picker = await screen.findByRole('dialog', { name: 'Add Video Element' });
    expect(within(picker).getByText(/No videos in the project yet/)).toBeTruthy();
    fireEvent.click(within(picker).getByRole('button', { name: 'Upload' }));
    const uploader = await screen.findByRole('dialog', { name: 'Upload Videos' });
    expect((uploader.querySelector('input[type=file]') as HTMLInputElement).accept).toContain('.mp4');
    fireEvent.click(within(uploader).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Upload Videos' })).toBeNull());
    expect(close).not.toHaveBeenCalled();
  });

  it('drops selections removed from the project while the picker is open', async () => {
    const first = asset('First', 'image');
    const second = asset('Second', 'image');
    const confirm = vi.fn();
    const props = { kind: 'image' as const, onConfirm: confirm, onClose: vi.fn(), onImportAssets: vi.fn() };
    const view = render(<MediaPickerDialog {...props} assets={[first, second]} />);
    const picker = await screen.findByRole('dialog', { name: 'Add Image Element' });
    fireEvent.click(within(picker).getByRole('button', { name: 'First' }));
    fireEvent.click(within(picker).getByRole('button', { name: 'Second' }));
    view.rerender(<MediaPickerDialog {...props} assets={[second]} />);
    await waitFor(() => expect(within(picker).getByText('1 selected')).toBeTruthy());
    fireEvent.click(within(picker).getByRole('button', { name: 'Add (1)' }));
    expect(confirm).toHaveBeenCalledWith([second]);
    view.rerender(<MediaPickerDialog {...props} assets={[]} />);
    await waitFor(() => expect(within(picker).getByRole('button', { name: 'Add' }).hasAttribute('disabled')).toBe(true));
  });
});

describe('upload media', { timeout: 30000 }, () => {
  it('rejects unsupported files, tracks drag state, and permits retry after an import failure', async () => {
    const pending = deferred();
    const onImport = vi.fn().mockReturnValueOnce(pending.promise).mockResolvedValueOnce(undefined);
    render(<UploadMediaDialog kind="video" onClose={vi.fn()} onImport={onImport} />);
    const dialog = await screen.findByRole('dialog', { name: 'Upload Videos' });
    const input = dialog.querySelector('input[type=file]') as HTMLInputElement;
    fireEvent.change(input, { target: { files: [new File(['x'], 'photo.png', { type: 'image/png' })] } });
    expect(screen.getByRole('alert').textContent).toBe('Select a supported video file.');
    expect(onImport).not.toHaveBeenCalled();
    const dropzone = within(dialog).getByText('Drop videos here');
    const files = [new File(['video'], 'clip.mp4', { type: 'video/mp4' })];
    const transfer = { files, dropEffect: '' };
    fireEvent.dragOver(dropzone, { dataTransfer: transfer });
    expect(transfer.dropEffect).toBe('copy');
    expect(within(dialog).getByText('Release to import videos')).toBeTruthy();
    fireEvent(dropzone, new MouseEvent('dragleave', { bubbles: true, relatedTarget: dropzone }));
    expect(within(dialog).getByText('Release to import videos')).toBeTruthy();
    fireEvent.dragLeave(dropzone, { relatedTarget: document.body });
    expect(within(dialog).getByText('Drop videos here')).toBeTruthy();
    fireEvent.drop(dropzone, { dataTransfer: transfer });
    expect(within(dialog).getByText('Importing videos…')).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: 'Close' }).hasAttribute('disabled')).toBe(true);
    const secondFiles = [new File(['other'], 'other.mp4', { type: 'video/mp4' })];
    fireEvent.drop(dropzone, { dataTransfer: { files: secondFiles } });
    expect(onImport).toHaveBeenCalledTimes(1);
    await act(async () => pending.reject(new Error('Disk full')));
    expect(screen.getByRole('alert').textContent).toBe('Disk full');
    expect(within(dialog).getByRole('button', { name: 'Close' }).hasAttribute('disabled')).toBe(false);
    fireEvent.change(input, { target: { files: secondFiles } });
    await waitFor(() => expect(onImport).toHaveBeenCalledTimes(2));
    expect(onImport).toHaveBeenLastCalledWith(secondFiles);
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  });

  it('reports unexpected import failures and ignores empty drops', async () => {
    const onImport = vi.fn().mockRejectedValue('Unavailable');
    render(<UploadMediaDialog kind="image" onClose={vi.fn()} onImport={onImport} />);
    const dialog = await screen.findByRole('dialog', { name: 'Upload Images' });
    const dropzone = within(dialog).getByText('Drop images here');
    fireEvent.drop(dropzone, { dataTransfer: { files: [] } });
    expect(onImport).not.toHaveBeenCalled();
    fireEvent.drop(dropzone, { dataTransfer: { files: [new File(['image'], 'image.png', { type: 'image/png' })] } });
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('Could not import the selected files.'));
    expect(within(dialog).getByRole('button', { name: 'Browse' }).hasAttribute('disabled')).toBe(false);
  });
});

describe('playlist icon picker', { timeout: 30000 }, () => {
  it('focuses the current icon, navigates the grid and saves default as null', async () => {
    const onSelect = vi.fn();
    const onOpenChange = vi.fn();
    render(<PlaylistIconPicker open anchor={null} icon="sun" onSelect={onSelect} onOpenChange={onOpenChange} />);
    const toolbar = await screen.findByRole('toolbar', { name: 'Playlist icon' });
    const sun = within(toolbar).getByRole('button', { name: 'Sun' });
    await waitFor(() => expect(document.activeElement).toBe(sun));
    fireEvent.keyDown(sun, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(sun);
    fireEvent.keyDown(sun, { key: 'ArrowRight' });
    expect(document.activeElement).toBe(within(toolbar).getByRole('button', { name: 'Moon' }));
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(within(toolbar).getByRole('button', { name: 'Praying hands' }));
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowUp' });
    fireEvent.click(within(toolbar).getByRole('button', { name: 'List' }));
    expect(onSelect).toHaveBeenCalledWith(null);
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('uses the default for unknown stored icons and saves a chosen icon', async () => {
    const onSelect = vi.fn();
    render(<PlaylistIconPicker open anchor={null} icon="unknown" onSelect={onSelect} onOpenChange={vi.fn()} />);
    const toolbar = await screen.findByRole('toolbar', { name: 'Playlist icon' });
    expect(within(toolbar).getByRole('button', { name: 'List' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(within(toolbar).getByRole('button', { name: 'Star' }));
    expect(onSelect).toHaveBeenCalledWith('star');
  });
});
