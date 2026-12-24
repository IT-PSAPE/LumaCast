// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { createDefaultProject, type StreamProject, type StreamSource } from '@lumacast/stream-model';
import { collectLibrarySources } from '../../../packages/stream-studio/src/library/source-library-model';
import { useSourceArrangement } from '../../../packages/stream-studio/src/features/sources/use-source-arrangement';
import { useSourceSelection } from '../../../packages/stream-studio/src/features/sources/use-source-selection';
import type { UseSourcesParams } from '../../../packages/stream-studio/src/features/sources/types';
import { createSource } from '../../../packages/stream-studio/src/shared/source-factory';

afterEach(cleanup);

function setup(options: { second?: Partial<StreamSource>; bound?: boolean; studio?: boolean; editing?: boolean } = {}) {
  const base = createDefaultProject();
  const sources = [
    createSource('text', base.output, 'Title', { id: 'a' }),
    createSource('color', base.output, 'Background', { id: 'b', ...options.second }),
  ];
  const project: StreamProject = {
    ...base, studioMode: options.studio ?? true, scenes: [{ ...base.scenes[0]!, sources }],
    sourceVisibilityHotkeys: options.bound ? { b: 'Control+F9' } : {},
  };
  const projectRef = { current: project };
  const setProjectValue = vi.fn((update: (current: StreamProject) => StreamProject) => {
    projectRef.current = update(projectRef.current);
  });
  const setActionError = vi.fn();
  const runtimes = { current: new Map() };
  const attachRuntime = vi.fn<UseSourcesParams['attachRuntime']>();
  const stopRuntime = vi.fn();
  const hook = renderHook(() => {
    const activeScene = projectRef.current.scenes[0]!;
    const selection = useSourceSelection(activeScene);
    const arrangement = useSourceArrangement({
      project: projectRef.current, projectRef, activeScene, workspaceKey: 'test', programProject: null, sceneEditing: options.editing,
      setProjectValue, setActionError, runtimes, attachRuntime, stopRuntime,
    } as unknown as UseSourcesParams, selection, vi.fn());
    return { ...arrangement, ...selection };
  });
  act(() => hook.result.current.commitSelection(['a', 'b'], 'b', 'a'));
  return {
    ...hook, projectRef, rows: () => projectRef.current.scenes[0]!.sources,
    setActionError, setProjectValue, stopRuntime, runtimes, attachRuntime,
  };
}

it('duplicates the entire selection as one edit without replacing the copied source', async () => {
  const { result, rows, setProjectValue } = setup();
  act(() => result.current.copySelectedSource('a'));
  await act(() => result.current.duplicateSelectedSource());
  expect(rows().map((source) => source.name)).toEqual(['Title', 'Background', 'Copy of Title', 'Copy of Background']);
  expect(result.current.selectedSourceIds).toEqual(rows().slice(2).map((source) => source.id));
  expect(setProjectValue).toHaveBeenCalledExactlyOnceWith(expect.any(Function), { historyLabel: 'duplicate source' });
  await act(() => result.current.pasteSource());
  expect(rows()).toHaveLength(5);
  expect(rows().at(-1)?.name).toBe('Copy of Title');
  expect(new Set(rows().map((source) => source.id)).size).toBe(5);
});

it('cuts an eligible Preview selection in one operation and can paste both sources', async () => {
  const { result, rows, setProjectValue } = setup();
  expect(result.current.canCutSelectedSource).toBe(true);
  act(() => result.current.cutSelectedSource());
  expect(rows()).toEqual([]);
  expect(result.current.selectedSourceIds).toEqual([]);
  expect(setProjectValue).toHaveBeenCalledExactlyOnceWith(expect.any(Function), { historyLabel: 'cut source' });
  await act(() => result.current.pasteSource());
  expect(rows().map((source) => source.kind)).toEqual(['text', 'color']);
});

it.each([
  { studio: false }, { bound: true }, { second: { locked: true } }, { second: { kind: 'camera' as const } },
  { second: { captureResourceId: 'capture' } },
])('keeps the entire selection and previous clipboard when cut cannot be reversed with %j', async (options) => {
  const { result, rows, setActionError, stopRuntime } = setup(options);
  act(() => result.current.copySelectedSource('a'));
  act(() => result.current.cutSelectedSource());
  expect(rows().map((source) => source.id)).toEqual(['a', 'b']);
  expect(setActionError).toHaveBeenCalledWith(expect.any(String));
  expect(stopRuntime).not.toHaveBeenCalled();
  await act(() => result.current.pasteSource());
  expect(rows().map((source) => source.name)).toEqual(['Title', 'Background', 'Copy of Title']);
});

it('releases cloned captures when the selection changes before duplication completes', async () => {
  const { result, rows, attachRuntime, stopRuntime, runtimes } = setup({ second: { kind: 'camera' } });
  let completeCapture!: () => void;
  const capture = new Promise<void>((resolve) => { completeCapture = resolve; });
  runtimes.current.set('b', { clone: vi.fn() });
  attachRuntime.mockReturnValue(capture);
  const pending = result.current.duplicateSelectedSource();
  act(() => result.current.selectSource('a'));
  await act(async () => { completeCapture(); await pending; });
  expect(stopRuntime).toHaveBeenCalledExactlyOnceWith(attachRuntime.mock.calls[0]![0].id);
  expect(rows()).toHaveLength(2);
  expect(result.current.selectedSourceIds).toEqual(['a']);
});

it('edits a shared library source in groups and other scenes without touching unrelated selections', () => {
  const { projectRef, rows, result, rerender, stopRuntime, setProjectValue } = setup({ bound: true });
  const other = { ...rows()[1]!, id: 'other' };
  const group = createSource('group', projectRef.current.output, 'Group', { id: 'parent', children: [other] });
  const outer = createSource('group', projectRef.current.output, 'Outer', { id: 'outer', children: [group] });
  projectRef.current.scenes.push({ id: 'second', name: 'Second', sources: [outer] });
  projectRef.current.sourceVisibilityHotkeys.other = 'Control+F10';
  rerender();
  const entry = () => collectLibrarySources(projectRef.current.scenes)[1]!;
  act(() => result.current.renameLibrarySource(entry(), '  New background '));
  expect(rows()[1]?.name).toBe('New background');
  expect(projectRef.current.scenes[1]?.sources[0]?.children?.[0]?.children?.[0]?.name).toBe('New background');
  expect(setProjectValue).toHaveBeenCalledExactlyOnceWith(expect.any(Function), { historyLabel: 'rename source' });
  rerender();
  act(() => result.current.deleteLibrarySource(entry()));
  expect(rows().map((row) => row.id)).toEqual(['a']);
  expect(projectRef.current.scenes[1]?.sources[0]?.children?.[0]?.children).toEqual([]);
  expect(projectRef.current.sourceVisibilityHotkeys).toEqual({});
  expect(result.current.selectedSourceIds).toEqual(['a']);
  expect(stopRuntime.mock.calls).toEqual([['b'], ['other']]);
  expect(setProjectValue).toHaveBeenCalledTimes(2);
});

it('prevents accidental library merges and stale delete confirmations', () => {
  const { projectRef, result, setActionError, setProjectValue, stopRuntime } = setup({ second: { kind: 'text' } });
  const entry = collectLibrarySources(projectRef.current.scenes)[1]!;
  result.current.renameLibrarySource(entry, '  ');
  result.current.renameLibrarySource(entry, 'Title');
  expect(setActionError).toHaveBeenCalledWith(expect.stringContaining('already uses'));
  projectRef.current = { ...projectRef.current, scenes: [] };
  result.current.deleteLibrarySource(entry);
  expect(setProjectValue).not.toHaveBeenCalled();
  expect(stopRuntime).not.toHaveBeenCalled();
});

it('cuts from a scene that is edited away from Program with Studio Mode off', () => {
  const { result, rows } = setup({ studio: false, editing: true });
  expect(result.current.canCutSelectedSource).toBe(true);
  act(() => result.current.cutSelectedSource());
  expect(rows()).toHaveLength(0);
});
