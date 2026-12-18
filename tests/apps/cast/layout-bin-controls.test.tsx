// @vitest-environment jsdom
import { useState } from 'react';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { DropdownMenu } from '@lumacast/ui';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BinControlsProvider, BinControlsSearchField, BinControlsViewOptions, useBinControls } from '../../../apps/cast/renderer/components/controls/bin-controls';
import { withContextMenu } from '../../../apps/cast/renderer/components/layout/with-context-menu';
import type { ResourceDrawerViewMode } from '../../../apps/cast/renderer/types/ui';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

function Controls() {
  const [search, setSearch] = useState('');
  const [mode, setMode] = useState<ResourceDrawerViewMode>('grid');
  const [size, setSize] = useState(4);
  return <BinControlsProvider searchValue={search} onSearchChange={setSearch} viewMode={mode}
    onViewModeChange={setMode} grid={{ value: size, min: 2, max: 8, step: 1, onChange: setSize }}>
    <BinControlsSearchField placeholder="Search assets" />
    <DropdownMenu trigger={<button>View options</button>}><BinControlsViewOptions /></DropdownMenu>
    <output>{mode} {size}</output>
  </BinControlsProvider>;
}

describe('bin controls', () => {
  it('propagates search and view changes and only shows grid settings in grid mode', async () => {
    const view = render(<Controls />);
    const search = view.getByRole('textbox', { name: 'Search' });
    expect(search.getAttribute('placeholder')).toBe('Search assets');
    fireEvent.change(search, { target: { value: 'news' } });
    expect((search as HTMLInputElement).value).toBe('news');
    fireEvent.click(view.getByRole('button', { name: 'View options' }));
    const slider = await view.findByRole('slider', {}, { timeout: 10000 });
    expect(slider.getAttribute('aria-valuenow')).toBe('4');
    fireEvent.keyDown(slider, { key: 'ArrowRight', code: 'ArrowRight' });
    fireEvent.keyUp(slider, { key: 'ArrowRight', code: 'ArrowRight' });
    expect(view.getByText('grid 5')).toBeTruthy();
    fireEvent.click(view.getByRole('menuitem', { name: 'List' }));
    expect(view.getByText('list 5')).toBeTruthy();
    fireEvent.click(view.getByRole('button', { name: 'View options' }));
    expect(await view.findByRole('menuitem', { name: 'Grid' }, { timeout: 10000 })).toBeTruthy();
    expect(view.queryByRole('slider')).toBeNull();
    fireEvent.click(view.getByRole('menuitem', { name: 'Grid' }));
    expect(view.getByText('grid 5')).toBeTruthy();
  }, 20000);

  it('reports missing providers and omits grid controls when there is no grid configuration', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    function Outside() { useBinControls(); return null; }
    expect(() => render(<Outside />)).toThrow('within BinControlsProvider');
    const view = render(<BinControlsProvider searchValue="" onSearchChange={() => {}} viewMode="grid" onViewModeChange={() => {}} grid={null}>
      <DropdownMenu trigger={<button>Views</button>}><BinControlsViewOptions /></DropdownMenu>
    </BinControlsProvider>);
    fireEvent.click(view.getByRole('button', { name: 'Views' }));
    expect(await view.findByRole('menuitem', { name: 'List' })).toBeTruthy();
    expect(view.queryByRole('slider')).toBeNull();
  });
});

describe('context menu wrapper', () => {
  it('wraps normal rows, bypasses overlay copies, and memoizes when requested', async () => {
    const { useContextMenu } = await import('@lumacast/ui');
    const Body = vi.fn(({ overlay }: { overlay: boolean }) => {
      return <span>{overlay ? 'Overlay' : 'Row'}</span>;
    });
    const Row = withContextMenu(Body, 'TestRow', { memo: true, bypass: (props) => props.overlay });
    function ContextCheck() {
      const context = useContextMenu();
      return <span>{context.state.open ? 'Open' : 'Closed'}</span>;
    }
    const Check = withContextMenu(ContextCheck, 'Check');
    const view = render(<><Row overlay={false} /><Check /></>);
    expect(view.getByText('Row')).toBeTruthy();
    expect(view.getByText('Closed')).toBeTruthy();
    const calls = Body.mock.calls.length;
    view.rerender(<><Row overlay={false} /><Check /></>);
    expect(Body).toHaveBeenCalledTimes(calls);
    view.rerender(<><Row overlay /><Check /></>);
    expect(view.getByText('Overlay')).toBeTruthy();
    await waitFor(() => expect(Body).toHaveBeenCalledTimes(calls + 1));
  });
});
