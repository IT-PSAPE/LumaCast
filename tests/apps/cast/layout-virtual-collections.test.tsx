// @vitest-environment jsdom
import { createRef, useCallback } from 'react';
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BinShell } from '../../../apps/cast/renderer/components/layout/bin-shell';
import { BinPanelLayout } from '../../../apps/cast/renderer/components/layout/collection-layout';
import { ThumbnailGrid, VirtualizedThumbnailGrid } from '../../../apps/cast/renderer/components/layout/thumbnail-grid';
import { VirtualizedList } from '../../../apps/cast/renderer/components/layout/virtualized-list';
import { GroupedVirtualizedCollection } from '../../../apps/cast/renderer/components/layout/virtualized-grouped-collection';
import { useScrollAreaActiveItem } from '../../../apps/cast/renderer/components/layout/use-scroll-active-item';

const items = Array.from({ length: 30 }, (_, index) => 'Item ' + index);
let viewport: HTMLDivElement;
let scroll: ReturnType<typeof vi.fn>;

beforeEach(() => {
  // Supply browser geometry that jsdom does not calculate.
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
    return this.hasAttribute('data-index') ? 20 : 100;
  });
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(500);
  viewport = document.createElement('div');
  document.body.append(viewport);
  scroll = vi.fn((options: ScrollToOptions) => {
    viewport.scrollTop = options.top ?? 0;
    window.requestAnimationFrame(() => viewport.dispatchEvent(new Event('scroll')));
  });
  Object.defineProperties(viewport, {
    scrollTo: { configurable: true, value: scroll },
    scrollHeight: { configurable: true, value: 600 },
    clientHeight: { configurable: true, value: 100 },
  });
});
afterEach(() => { cleanup(); viewport.remove(); vi.restoreAllMocks(); });
// The list library notices the end of scrolling with a 150 ms timer it never clears. Let it run while there still is a window.
afterAll(() => new Promise((resolve) => { setTimeout(resolve, 200); }));

function ListHarness({ active, retained = [], onScrollRef }: {
  active?: number | null;
  retained?: number[];
  onScrollRef?: ReturnType<typeof createRef<((index: number) => void) | null>>;
}) {
  const getScrollElement = useCallback(() => viewport, []);
  return <VirtualizedList getScrollElement={getScrollElement} estimateSize={20} overscan={0}
    activeIndex={active} retainedIndexes={retained} scrollToIndexRef={onScrollRef}>
    {items.map((item) => <button key={item}>{item}</button>)}
  </VirtualizedList>;
}

describe('virtual collections', () => {
  it('renders a window, retains requested rows, and scrolls to active and requested indexes', async () => {
    const onScrollRef = createRef<((index: number) => void) | null>();
    const view = render(<ListHarness retained={[20, -1, 99]} onScrollRef={onScrollRef} />);
    expect(view.queryByText('Item 0')).toBeTruthy();
    expect(view.queryByText('Item 20')?.parentElement?.dataset.retained).toBe('true');
    expect(view.queryByText('Item 29')).toBeNull();
    expect(onScrollRef.current).toBeTypeOf('function');
    view.rerender(<ListHarness active={24} retained={[20]} onScrollRef={onScrollRef} />);
    await waitFor(() => expect(scroll).toHaveBeenCalled());
    await waitFor(() => expect(view.queryByText('Item 24')).toBeTruthy());
    act(() => onScrollRef.current?.(1));
    await waitFor(() => expect(view.queryByText('Item 1')).toBeTruthy());
    view.unmount();
    expect(onScrollRef.current).toBeNull();
  });

  it('attaches to a scroll root that becomes available after mounting', async () => {
    let root: HTMLElement | null = null;
    const getScrollElement = () => root;
    const view = render(<VirtualizedList getScrollElement={getScrollElement} estimateSize={(index) => index === 0 ? 30 : 20} overscan={0}>
      {'First text'}{'Second text'}
    </VirtualizedList>);
    expect(view.queryByText('First text')).toBeNull();
    root = viewport;
    await waitFor(() => expect(view.getByText('First text')).toBeTruthy());
    expect(view.getByText('Second text')).toBeTruthy();
  });

  it('keeps focus on the newly focused row when moving within a list', async () => {
    const view = render(<ListHarness />);
    act(() => view.getByText('Item 0').focus());
    act(() => view.getByText('Item 1').focus());
    await waitFor(() => expect(view.getByText('Item 1').parentElement?.dataset.retained).toBe('true'));
    act(() => { viewport.scrollTop = 400; fireEvent.scroll(viewport); });
    expect(view.getByText('Item 1')).toBeTruthy();
  });

  it('keeps a focused row mounted while scrolling and releases it after focus leaves', async () => {
    const view = render(<><ListHarness /><button>Outside</button></>);
    const first = view.getByText('Item 0');
    act(() => first.focus());
    act(() => { viewport.scrollTop = 400; fireEvent.scroll(viewport); });
    expect(view.queryByText('Item 0')).toBeTruthy();
    expect(first.parentElement?.dataset.retained).toBe('true');
    act(() => view.getByText('Outside').focus());
    await waitFor(() => expect(view.queryByText('Item 0')).toBeNull());
  });

  it('groups thumbnail rows and retains the row containing a dragged tile', async () => {
    const getScrollElement = () => viewport;
    const view = render(<VirtualizedThumbnailGrid columns={3} getScrollElement={getScrollElement}
      estimateRowSize={20} overscan={0} activeIndex={-1} retainedIndexes={[19]} aria-label="Tiles">
      {items.map((item) => <button key={item}>{item}</button>)}
    </VirtualizedThumbnailGrid>);
    expect(view.getByLabelText('Tiles')).toBeTruthy();
    expect(view.getByText('Item 19').parentElement?.style.gridTemplateColumns).toContain('repeat(3');
    expect(view.queryByText('Item 20')).toBeTruthy();
    expect(view.queryByText('Item 21')).toBeNull();
    act(() => { viewport.scrollTop = 100; fireEvent.scroll(viewport); });
    await waitFor(() => expect(view.queryByText('Item 21')).toBeTruthy());
  });

  it('uses the bin scroll root for grouped list and grid sections, including empty sections', async () => {
    const sections = [
      { key: 'one', label: 'First section', items: ['A', 'B', 'C'] },
      { key: 'two', label: 'Empty section', items: [] },
    ];
    const props = {
      sections, gridItemSize: 2, overscan: 10,
      getItemKey: (item: string) => item,
      renderListItem: (item: string, index: number, section: { key: string }) => <span>{section.key} list {index}: {item}</span>,
      renderGridItem: (item: string, index: number, section: { key: string }) => <span>{section.key} grid {index}: {item}</span>,
      renderEmptyState: (section: { key: string }) => <span>Empty {section.key}</span>,
    };
    const view = render(<BinShell><BinShell.Content><GroupedVirtualizedCollection {...props} /></BinShell.Content></BinShell>);
    await waitFor(() => expect(view.getByText('First section')).toBeTruthy());
    expect(view.getByText('one grid 2: C')).toBeTruthy();
    expect(view.getByText('Empty two')).toBeTruthy();
    view.rerender(<BinShell><BinShell.Content><GroupedVirtualizedCollection {...props} mode="list" /></BinShell.Content></BinShell>);
    expect(view.getByText('one list 2: C')).toBeTruthy();
    expect(view.getByText('Empty section')).toBeTruthy();
  });

  it('supports plain and virtual bin layouts in both view modes', async () => {
    const view = render(<BinShell><BinShell.Content>
      <BinPanelLayout gridItemSize={2}><span>Grid item</span></BinPanelLayout>
    </BinShell.Content></BinShell>);
    expect(view.getByText('Grid item').parentElement?.style.gridTemplateColumns).toContain('repeat(2');
    view.rerender(<BinShell><BinShell.Content><BinPanelLayout gridItemSize={2} mode="list" listClassName="custom"><span>List item</span></BinPanelLayout></BinShell.Content></BinShell>);
    expect(view.getByText('List item').parentElement?.className).toContain('custom');
    view.rerender(<BinShell><BinShell.Content><BinPanelLayout gridItemSize={2} virtualize mode="list"><span>Virtual list</span></BinPanelLayout></BinShell.Content></BinShell>);
    await waitFor(() => expect(view.getByText('Virtual list')).toBeTruthy());
    view.rerender(<BinShell><BinShell.Content><BinPanelLayout gridItemSize={2} virtualize><span>Virtual grid</span></BinPanelLayout></BinShell.Content></BinShell>);
    expect(view.getByText('Virtual grid')).toBeTruthy();
  });

  it('scrolls an active item into view only when it becomes active', () => {
    const scrollIntoView = vi.fn();
    function Active({ active }: { active: boolean }) {
      const ref = useScrollAreaActiveItem(active);
      return <div ref={(node) => { if (node) node.scrollIntoView = scrollIntoView; ref.current = node; }}>Active</div>;
    }
    const view = render(<Active active={false} />);
    expect(scrollIntoView).not.toHaveBeenCalled();
    view.rerender(<Active active />);
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest', inline: 'nearest' });
    view.rerender(<Active active />);
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
  });

  it.each([
    { columns: 0, expected: 1 }, { columns: -2, expected: 1 },
    { columns: NaN, expected: 1 }, { columns: Infinity, expected: 1 }, { columns: 2.7, expected: 2 },
  ])('uses a safe whole column count for $columns', ({ columns, expected }) => {
    const view = render(<BinShell><BinShell.Content>
      <VirtualizedThumbnailGrid columns={columns} getScrollElement={() => viewport} estimateRowSize={20} overscan={10}>
        {['A', 'B', 'C'].map((item) => <span key={item}>{item}</span>)}
      </VirtualizedThumbnailGrid>
      <GroupedVirtualizedCollection sections={[{ key: 'group', label: 'Group', items: ['D', 'E', 'F'] }]}
        gridItemSize={columns} overscan={10} getItemKey={(item) => item}
        renderGridItem={(item) => <span>{item}</span>} renderListItem={(item) => <span>{item}</span>}
        renderEmptyState={() => null} />
    </BinShell.Content></BinShell>);
    expect(view.getByText('A').parentElement?.style.gridTemplateColumns).toContain(`repeat(${expected},`);
    expect(view.getByText('D').parentElement?.style.gridTemplateColumns).toContain(`repeat(${expected},`);
    expect(view.getByText('A').parentElement === view.getByText('B').parentElement).toBe(expected > 1);
    expect(view.getByText('D').parentElement === view.getByText('E').parentElement).toBe(expected > 1);
  });

  it('preserves grid attributes and children', () => {
    const { getByLabelText } = render(<ThumbnailGrid columns={4} aria-label="Thumbnails" className="custom"><span>Tile</span></ThumbnailGrid>);
    expect(getByLabelText('Thumbnails').style.gridTemplateColumns).toBe('repeat(4, minmax(0, 1fr))');
    expect(getByLabelText('Thumbnails').className).toContain('custom');
  });
});
