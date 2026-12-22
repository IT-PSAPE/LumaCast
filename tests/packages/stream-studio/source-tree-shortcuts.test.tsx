// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createDefaultProject } from '@lumacast/stream-model';
import { createMeterLevels } from '../../../packages/stream-studio/src/audio/meter-levels';
import { createSource } from '../../../packages/stream-studio/src/shared/source-factory';
import { SourcesDock, type SourcesDockParts, type SourcesDockProps } from '../../../packages/stream-studio/src/docks/sources-dock';

vi.mock('../../../packages/stream-studio/src/docks/source-properties', () => ({ SourceProperties: () => null }));

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  Object.defineProperty(HTMLElement.prototype, 'getAnimations', { configurable: true, value: () => [] });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(HTMLElement.prototype, 'getAnimations');
});

function setup() {
  const output = createDefaultProject().output;
  const sources = [createSource('text', output, 'Title'), createSource('color', output, 'Backdrop')];
  const props = {
    sources, selectedSource: sources[1], selectedSourceIds: [sources[1]!.id], collapsedGroupIds: [], meterLevels: createMeterLevels(),
    onSelectSourceRow: vi.fn(), onSelectAllSources: vi.fn(), onClearSourceSelection: vi.fn(),
    onUpdateSource: vi.fn(), onReorderSources: vi.fn(), properties: { platform: 'darwin', working: false },
    chrome: ({ body }: SourcesDockParts) => body,
  } as unknown as SourcesDockProps;
  const view = render(<SourcesDock {...props} />);
  const row = screen.getAllByRole('treeitem')[0]!;
  act(() => row.focus());
  return { props, view, row };
}

it('scopes selection and sibling reorder to tree rows and respects nested buttons', () => {
  const { props, row } = setup();
  fireEvent.keyDown(row, { key: 'a', ctrlKey: true });
  fireEvent.keyDown(row, { key: 'a', metaKey: true, shiftKey: true });
  expect(props.onSelectAllSources).not.toHaveBeenCalled();
  fireEvent.keyDown(row, { key: 'a', metaKey: true });
  expect(props.onSelectAllSources).toHaveBeenCalledOnce();
  const lock = screen.getByRole('button', { name: 'Lock Backdrop' });
  act(() => lock.focus());
  fireEvent.keyDown(lock, { key: 'a', metaKey: true });
  fireEvent.keyDown(lock, { key: 'ArrowDown', metaKey: true });
  expect(props.onSelectAllSources).toHaveBeenCalledOnce();
  expect(props.onReorderSources).not.toHaveBeenCalled();
  act(() => row.focus());
  fireEvent.keyDown(row, { key: 'ArrowDown', metaKey: true });
  expect(props.onReorderSources).toHaveBeenCalledExactlyOnceWith(null, props.sources.map((source) => source.id).reverse());
});

it('keeps focus in the tree after removing the focused row and follows a pasted source', async () => {
  const { props, view } = setup();
  view.rerender(<SourcesDock {...props} sources={[]} selectedSource={null} selectedSourceIds={[]} />);
  await act(async () => {});
  expect(document.activeElement).toBe(screen.getByRole('tree'));
  view.rerender(<SourcesDock {...props} />);
  expect(document.activeElement).toBe(screen.getAllByRole('treeitem')[0]);
});

it('guards rename modifiers and returns focus to the source after Escape', async () => {
  const { row, props } = setup();
  fireEvent.keyDown(row, { key: 'F2', metaKey: true });
  expect(screen.queryByRole('textbox')).toBeNull();
  fireEvent.keyDown(row, { key: 'F2' });
  const input = screen.getByRole('textbox');
  fireEvent.change(input, { target: { value: 'Updated' } });
  fireEvent.keyDown(input, { key: 'Escape', shiftKey: true });
  expect(screen.getByRole('textbox')).toBe(input);
  fireEvent.keyDown(input, { key: 'Escape' });
  await act(async () => {});
  expect(props.onUpdateSource).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(row);
});
