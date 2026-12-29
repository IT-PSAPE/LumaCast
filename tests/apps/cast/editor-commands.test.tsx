// @vitest-environment jsdom
import { markErrorShown } from '../../../apps/cast/renderer/runtime/readable-error';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MediaAsset, SlideElement } from '@lumacast/composition';
import type { ActiveEditorSource } from '@lumacast/canvas';
import { useElementCommands } from '../../../apps/cast/renderer/contexts/element/use-element-commands';
import { MediaPickerDialog } from '@renderer/components/overlays/media-picker-dialog';

const fixture = vi.hoisted(() => ({
  elementsBySlide: new Map<string, SlideElement[]>(),
  api: {
    getPathForFile: vi.fn(), createMediaAsset: vi.fn(), updateMediaAssetSrc: vi.fn(),
    deleteMediaAsset: vi.fn(), createOverlay: vi.fn(), setOverlayEnabled: vi.fn(),
  },
}));
vi.mock('../../../apps/cast/renderer/contexts/workbench-context', () => ({
  useWorkbench: () => ({ state: { overlayDefaults: { animationKind: 'fade', durationMs: 300, autoClearDurationMs: 900 } } }),
}));
vi.mock('../../../apps/cast/renderer/contexts/use-project-content', () => ({
  useProjectContent: () => ({ slideElementsBySlideId: fixture.elementsBySlide }),
}));
vi.mock('@renderer/contexts/app-context', () => ({ useCast: () => ({ applyPatchLocally: vi.fn() }) }));
vi.mock('@renderer/runtime/cast-gateway', () => ({ castApi: fixture.api }));

function source(mode: string, present = true, elements: SlideElement[] = [], themeType = 'presentation') {
  const entity = present ? { id: 'entity', elements } : null;
  return {
    mode, entityId: entity?.id ?? null, hasSource: present, editable: true, elements,
    replaceElements: vi.fn(), meta: {
      slideId: entity?.id ?? null, overlay: entity, theme: entity, stage: entity, themeType,
    },
  } as unknown as ActiveEditorSource;
}

function setup(editor: ActiveEditorSource, itemType: 'presentation' | 'lyric' = 'presentation') {
  const mutatePatch = vi.fn(async (action: () => Promise<unknown>) => action());
  const setStatusText = vi.fn();
  const pushHistorySnapshot = vi.fn();
  const selectElements = vi.fn();
  const { result } = renderHook(() => useElementCommands({
    activeEditorSource: editor, currentItemRef: { type: itemType, id: 'item' },
    mutatePatch, setStatusText, pushHistorySnapshot, selectElements,
  } as unknown as Parameters<typeof useElementCommands>[0]));
  return { result, mutatePatch, setStatusText, pushHistorySnapshot, selectElements };
}
function asset(type: MediaAsset['type']): MediaAsset {
  return { id: 'asset', name: 'Sample', type, src: 'cast-media://asset' } as MediaAsset;
}
function file(name: string, type: string) { return new File(['sample'], name, { type }); }
function enablePickerDom() {
  class Observer { observe() {} unobserve() {} disconnect() {} }
  vi.stubGlobal('ResizeObserver', Observer);
  vi.stubGlobal('IntersectionObserver', Observer);
  Object.defineProperty(HTMLElement.prototype, 'getAnimations', { configurable: true, value: () => [] });
}

beforeEach(() => { vi.resetAllMocks(); fixture.elementsBySlide.clear(); });
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(HTMLElement.prototype, 'getAnimations');
});

describe('editor creation commands', () => {
  it.each([
    ['item-editor', 'Added text element', 'Added shape element'],
    ['overlay-editor', 'Added overlay text', 'Added overlay shape'],
    ['theme-editor', 'Added theme text', 'Added theme shape'],
    ['stage-editor', 'Added stage text', 'Added stage shape'],
  ])('creates and selects text and shapes in %s', async (mode, textStatus, shapeStatus) => {
    const editor = source(mode);
    const { result, setStatusText, selectElements, pushHistorySnapshot } = setup(editor);
    await act(async () => { await result.current.createText(); });
    const text = vi.mocked(editor.replaceElements).mock.calls[0][0][0];
    expect(text).toMatchObject({ slideId: 'entity', type: 'text', payload: { text: mode === 'overlay-editor' ? 'New Overlay Text' : 'New Text Element' } });
    expect(selectElements).toHaveBeenCalledWith([text.id]);
    expect(setStatusText).toHaveBeenCalledWith(textStatus);
    await act(async () => { await result.current.createShape(); });
    const shape = vi.mocked(editor.replaceElements).mock.calls[1][0][0];
    expect(shape).toMatchObject({ slideId: 'entity', type: 'shape', payload: { fillEnabled: true } });
    expect(setStatusText).toHaveBeenCalledWith(shapeStatus);
    expect(pushHistorySnapshot).toHaveBeenCalledTimes(2);
  });

  it('cascades text and places overlays above existing layers', async () => {
    const existing = [{ id: 'old', x: 210, y: 460, zIndex: 37 } as SlideElement];
    const editor = source('overlay-editor', true, existing);
    const { result } = setup(editor);
    await act(async () => { await result.current.createText(); });
    expect(vi.mocked(editor.replaceElements).mock.calls[0][0][1]).toMatchObject({ x: 258, y: 508, zIndex: 38 });
  });

  it('protects existing lyric text in the item and theme editors', async () => {
    const text = { id: 'text', slideId: 'entity', type: 'text', payload: { text: 'Verse' } } as SlideElement;
    fixture.elementsBySlide.set('entity', [text]);
    const item = source('item-editor', true, [text]);
    const a = setup(item, 'lyric');
    await act(async () => { await a.result.current.createText(); });
    expect(item.replaceElements).not.toHaveBeenCalled();
    expect(a.setStatusText).toHaveBeenCalledWith(expect.stringContaining('one text element'));
    const theme = source('theme-editor', true, [text], 'lyric');
    const b = setup(theme);
    await act(async () => { await b.result.current.createText(); });
    expect(theme.replaceElements).not.toHaveBeenCalled();
    expect(b.setStatusText).toHaveBeenCalledWith(expect.stringContaining('existing lyric text'));
  });

  it.each(['item-editor', 'overlay-editor', 'theme-editor', 'stage-editor', 'show'])('ignores missing source for %s', async (mode) => {
    const editor = source(mode, false);
    const { result, setStatusText } = setup(editor);
    await act(async () => {
      await result.current.createText();
      await result.current.createShape();
      await result.current.createFromMedia(asset('image'), 4, 5);
    });
    expect(editor.replaceElements).not.toHaveBeenCalled();
    expect(setStatusText).not.toHaveBeenCalled();
  });

  it.each(['item-editor', 'overlay-editor', 'theme-editor', 'stage-editor'])('places image and video in %s', async (mode) => {
    const editor = source(mode);
    const { result } = setup(editor);
    await act(async () => { await result.current.createFromMedia(asset('image'), 13, 29); });
    await act(async () => { await result.current.createFromMedia(asset('video'), 41, 57); });
    const calls = vi.mocked(editor.replaceElements).mock.calls;
    expect(calls[0][0][0]).toMatchObject({ type: 'image', x: 13, y: 29, payload: { src: 'cast-media://asset' } });
    expect(calls[1][0][0]).toMatchObject({ type: 'video', x: 41, y: 57, payload: { loop: true, autoplay: true } });
  });

  it('creates, enables and removes overlays and media through persistence', async () => {
    const { result, setStatusText } = setup(source('item-editor'));
    await act(async () => {
      await result.current.createOverlay();
      await result.current.toggleOverlay('overlay', false);
      await result.current.toggleOverlay('overlay', true);
      await result.current.deleteMedia('asset');
    });
    expect(fixture.api.createOverlay).toHaveBeenCalledWith(expect.objectContaining({
      animation: { kind: 'fade', durationMs: 300, autoClearDurationMs: 900 },
    }));
    expect(fixture.api.setOverlayEnabled).toHaveBeenNthCalledWith(1, 'overlay', false);
    expect(fixture.api.setOverlayEnabled).toHaveBeenNthCalledWith(2, 'overlay', true);
    expect(fixture.api.deleteMediaAsset).toHaveBeenCalledWith('asset');
    expect(setStatusText).toHaveBeenLastCalledWith('Media removed');
  });
});

const imported = { upserts: { mediaAssets: [{ id: 'imported' }] } };

describe('media import and replacement', () => {
  it('keeps the picker open on total failure and closes after a successful retry', async () => {
    enablePickerDom();
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { result, setStatusText } = setup(source('item-editor'));
    fixture.api.getPathForFile.mockReturnValue('/media/photo.png');
    fixture.api.createMediaAsset.mockRejectedValueOnce(new Error('Disk full')).mockResolvedValueOnce(imported);
    render(<MediaPickerDialog assets={[]} kind="image" onConfirm={vi.fn()} onClose={vi.fn()}
      onImportAssets={(files, kind) => result.current.importMedia(files, kind, { rejectOnNoImports: true })} />);
    const picker = await screen.findByRole('dialog', { name: 'Add Image Element' });
    fireEvent.click(within(picker).getByRole('button', { name: 'Upload' }));
    const upload = await screen.findByRole('dialog', { name: 'Upload Images' });
    const input = upload.querySelector('input[type=file]')!;
    const files = [file('photo.png', 'image/png')];
    fireEvent.change(input, { target: { files } });
    await waitFor(() => expect(within(upload).getByRole('alert').textContent).toBe('No media imported. Disk full'));
    expect(setStatusText).toHaveBeenCalledWith('No media imported. Disk full');
    fireEvent.change(input, { target: { files } });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Upload Images' })).toBeNull());
    expect(fixture.api.createMediaAsset).toHaveBeenCalledTimes(2);
    expect(setStatusText).toHaveBeenLastCalledWith('Media imported');
    errors.mockRestore();
  }, 30000);

  it('accepts partial imports without retrying files that already succeeded', async () => {
    enablePickerDom();
    const { result, setStatusText } = setup(source('item-editor'));
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    fixture.api.getPathForFile.mockImplementation((f: File) => {
      if (f.name === 'unavailable.png') throw new Error('Path unavailable');
      return '/media/' + f.name;
    });
    fixture.api.createMediaAsset.mockRejectedValueOnce(new Error('Unreadable')).mockResolvedValueOnce(imported);
    render(<MediaPickerDialog assets={[]} kind="image" onConfirm={vi.fn()} onClose={vi.fn()}
      onImportAssets={(files, kind) => result.current.importMedia(files, kind, { rejectOnNoImports: true })} />);
    const picker = await screen.findByRole('dialog', { name: 'Add Image Element' });
    fireEvent.click(within(picker).getByRole('button', { name: 'Upload' }));
    const upload = await screen.findByRole('dialog', { name: 'Upload Images' });
    fireEvent.change(upload.querySelector('input[type=file]')!, { target: {
      files: [file('bad.png', 'image/png'), file('good.png', 'image/png'), file('unavailable.png', 'image/png')],
    } });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Upload Images' })).toBeNull());
    expect(fixture.api.createMediaAsset).toHaveBeenCalledTimes(2);
    expect(setStatusText).toHaveBeenLastCalledWith(expect.stringContaining('Imported 1 media item(s); 2 could not be imported'));
    errors.mockRestore();
  }, 30000);

  it('rejects missing paths and unsupported files only when the picker requests it', async () => {
    const { result } = setup(source('item-editor'));
    fixture.api.getPathForFile.mockReturnValue('');
    await act(async () => {
      await expect(result.current.importMedia([file('photo.png', 'image/png')], 'image', { rejectOnNoImports: true }))
        .rejects.toThrow('absolute file paths');
      await expect(result.current.importMedia([file('notes.txt', 'text/plain')], 'image', { rejectOnNoImports: true }))
        .rejects.toThrow('supported image');
      await expect(result.current.importMedia([file('notes.txt', 'text/plain')], 'image')).resolves.toBeUndefined();
    });
    expect(fixture.api.createMediaAsset).not.toHaveBeenCalled();
  });

  it('continues importing after failures and reports all skipped files', async () => {
    const { result, setStatusText } = setup(source('item-editor'));
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    fixture.api.getPathForFile.mockImplementation((f: File) => f.name === 'missing.png' ? '' : '/media/' + f.name);
    fixture.api.createMediaAsset.mockRejectedValueOnce(new Error("Error invoking remote method 'media': Error: Disk full")).mockResolvedValue(imported);
    await act(async () => { await result.current.importMedia([
      file('bad.png', 'image/png'), file('good.png', 'image/png'), file('missing.png', 'image/png'), file('notes.txt', 'text/plain'),
    ]); });
    expect(fixture.api.createMediaAsset).toHaveBeenCalledTimes(2);
    expect(fixture.api.createMediaAsset).toHaveBeenLastCalledWith({ name: 'good.png', type: 'image', src: 'cast-media://%2Fmedia%2Fgood.png' });
    expect(setStatusText).toHaveBeenLastCalledWith(expect.stringContaining('Imported 1 media item(s)'));
    expect(setStatusText.mock.calls.at(-1)?.[0]).toMatch(/1 could not be imported.*1 without file paths.*1 unsupported/);
    errors.mockRestore();
  });

  it('reports full success, unsupported files, missing paths and remote errors', async () => {
    const { result, setStatusText } = setup(source('item-editor'));
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    fixture.api.getPathForFile.mockReturnValue('/media/file');
    fixture.api.createMediaAsset.mockResolvedValueOnce(imported);
    await act(async () => { expect(await result.current.importMedia([file('song.mp3', 'audio/mpeg')])).toEqual(['imported']); });
    expect(setStatusText).toHaveBeenLastCalledWith('Media imported');
    await act(async () => { await result.current.importMedia([file('file.txt', 'text/plain')], 'image'); });
    expect(setStatusText).toHaveBeenLastCalledWith(expect.stringContaining('supported image'));
    fixture.api.getPathForFile.mockReturnValue('');
    await act(async () => { await result.current.importMedia([file('photo.png', 'image/png')]); });
    expect(setStatusText).toHaveBeenLastCalledWith(expect.stringContaining('absolute file paths'));
    fixture.api.getPathForFile.mockReturnValue('/media/file');
    fixture.api.createMediaAsset.mockRejectedValueOnce(new Error("Error invoking remote method 'media': Error: Disk full"));
    await act(async () => { await result.current.importMedia([file('photo.png', 'image/png')]); });
    expect(setStatusText).toHaveBeenLastCalledWith('No media imported. Disk full');
    errors.mockRestore();
  });

  it('preserves the old source on missing paths or failed replacements and permits retry', async () => {
    const { result, setStatusText } = setup(source('item-editor'));
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const image = file('photo.png', 'image/png');
    await act(async () => { await result.current.changeMediaSrc('asset', image); });
    expect(fixture.api.updateMediaAssetSrc).not.toHaveBeenCalled();
    expect(setStatusText).toHaveBeenLastCalledWith(expect.stringContaining('absolute file path'));
    fixture.api.getPathForFile.mockReturnValue('/media/photo.png');
    fixture.api.updateMediaAssetSrc.mockRejectedValueOnce(new Error('Copy failed'));
    await act(async () => { await result.current.changeMediaSrc('asset', image); });
    expect(setStatusText).toHaveBeenLastCalledWith('Media source not updated. Copy failed');
    // Told once already, so the status bar does not repeat it.
    const shown = new Error('Disk full');
    markErrorShown(shown);
    fixture.api.updateMediaAssetSrc.mockRejectedValueOnce(shown);
    await act(async () => { await result.current.changeMediaSrc('asset', image); });
    expect(setStatusText).toHaveBeenLastCalledWith('Media source not updated');
    await act(async () => { await result.current.changeMediaSrc('asset', image); });
    expect(setStatusText).toHaveBeenLastCalledWith('Media source updated');
    errors.mockRestore();
  });
});
