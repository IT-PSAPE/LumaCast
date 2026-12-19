// @vitest-environment jsdom
import { useState } from 'react';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WorkbenchProvider, useWorkbench } from '../../../apps/cast/renderer/contexts/workbench-context';
import type { WorkbenchMode } from '../../../apps/cast/renderer/types/ui';
import { AppToolbar } from '../../../apps/cast/renderer/features/workbench/app-toolbar';
import { InlineMenuBar } from '../../../apps/cast/renderer/features/workbench/inline-menu-bar';
import { useEditorLeftPanelNav } from '../../../apps/cast/renderer/features/workbench/use-editor-left-panel-nav';

const fixture = vi.hoisted(() => ({
  getMenus: vi.fn(), popup: vi.fn(), toggle: vi.fn(),
  selected: null as string | null,
  visible: new Set(['show-left', 'show-bottom', 'show-right']),
}));
vi.mock('@renderer/runtime/cast-gateway', () => ({
  castApi: { platform: 'linux', getInlineWindowMenuItems: fixture.getMenus, popupInlineWindowMenu: fixture.popup },
}));
vi.mock('@renderer/components/layout/panel-split/split-panel', () => ({
  usePanelRoute: () => ({
    meta: { isPanelVisible: (_split: string, pane: string) => fixture.visible.has(pane) },
    actions: { togglePanel: fixture.toggle },
  }),
}));
vi.mock('../../../apps/cast/renderer/contexts/canvas/canvas-context', () => ({
  useElements: () => ({ selectedElementId: fixture.selected }),
}));

const modes: WorkbenchMode[] = ['show', 'stream', 'item-editor', 'overlay-editor', 'theme-editor', 'stage-editor', 'automation-editor', 'settings'];
function ModeControls() {
  const { state, actions } = useWorkbench();
  const [count, setCount] = useState(0);
  return <>
    <output aria-label="Current mode">{state.workbenchMode}</output>
    {modes.map((mode) => <button key={mode} onClick={() => actions.setWorkbenchMode(mode)}>Go {mode}</button>)}
    <button onClick={() => setCount((value) => value + 1)}>Update {count}</button>
  </>;
}

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  fixture.selected = null;
  fixture.visible = new Set(['show-left', 'show-bottom', 'show-right']);
  fixture.getMenus.mockResolvedValue([{ id: 'file', label: 'File' }, { id: 'edit', label: 'Edit' }]);
  fixture.popup.mockResolvedValue(undefined);
});
afterEach(cleanup);

describe('workbench toolbar', () => {
  it('changes views, opens settings and routes panel toggles to the matching split', async () => {
    const openPalette = vi.fn();
    render(<WorkbenchProvider><AppToolbar onOpenCommandPalette={openPalette} outputs={<span>Outputs</span>} assistant={<span>Assistant</span>} /><ModeControls /></WorkbenchProvider>);
    expect(screen.getByText('Outputs')).toBeTruthy();
    expect(screen.getByText('Assistant')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Open command palette' }));
    expect(openPalette).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: 'Hide Left panel' }));
    expect(fixture.toggle).toHaveBeenLastCalledWith('show-main', 'show-left');
    fireEvent.click(screen.getByRole('button', { name: 'Stream' }));
    expect(screen.getByLabelText('Current mode').textContent).toBe('stream');
    fireEvent.click(screen.getByRole('button', { name: 'Show Bottom panel' }));
    expect(fixture.toggle).toHaveBeenLastCalledWith('stream-center-split', 'stream-bottom');
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    fireEvent.click(screen.getByRole('button', { name: 'Show Right panel' }));
    expect(fixture.toggle).toHaveBeenLastCalledWith('edit-main', 'edit-right');
    fireEvent.click(screen.getByRole('button', { name: 'Application views' }));
    fireEvent.click(within(screen.getByRole('menu')).getByText('Overlay'));
    expect(screen.getByLabelText('Current mode').textContent).toBe('overlay-editor');
    fireEvent.click(screen.getByRole('button', { name: 'More views' }));
    fireEvent.click(within(screen.getByRole('menu')).getByText('Themes'));
    expect(screen.getByLabelText('Current mode').textContent).toBe('theme-editor');
    fireEvent.click(screen.getByRole('button', { name: 'Show Left panel' }));
    expect(fixture.toggle).toHaveBeenLastCalledWith('editor-main', 'editor-left');
    for (const mode of ['overlay-editor', 'stage-editor', 'automation-editor'] as const) {
      fireEvent.click(screen.getByRole('button', { name: `Go ${mode}` }));
      expect(screen.getByRole('group', { name: 'Panel visibility' })).toBeTruthy();
    }
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    expect(screen.getByLabelText('Current mode').textContent).toBe('settings');
    expect(screen.queryByRole('group', { name: 'Panel visibility' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    expect(screen.getByLabelText('Current mode').textContent).toBe('settings');
    await waitFor(() => expect(fixture.getMenus).toHaveBeenCalled());
  }, 20000);

  it('opens native menus at the button bounds and clears the pressed state after dismissal', async () => {
    let finish!: () => void;
    fixture.popup.mockReturnValue(new Promise<void>((resolve) => { finish = resolve; }));
    render(<InlineMenuBar />);
    const file = await screen.findByRole('button', { name: 'File' });
    vi.spyOn(file, 'getBoundingClientRect').mockReturnValue({ left: 10, bottom: 24 } as DOMRect);
    fireEvent.click(file);
    expect(fixture.popup).toHaveBeenCalledWith('file', { x: 10, y: 26 });
    expect(file.getAttribute('aria-pressed')).toBe('true');
    await act(async () => finish());
    expect(file.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(screen.getByRole('button', { name: 'Application menu' }));
    expect(fixture.popup).toHaveBeenLastCalledWith('application-menu', { x: 0, y: 2 });
  });

  it('ignores menu results after unmount and reports a failed menu request', async () => {
    let resolve!: (items: object[]) => void;
    fixture.getMenus.mockReturnValueOnce(new Promise((done) => { resolve = done; }));
    const view = render(<InlineMenuBar />);
    view.unmount();
    await act(async () => resolve([{ id: 'file', label: 'File' }]));
    expect(view.container.textContent).toBe('');
    const error = new Error('Menu unavailable');
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    fixture.getMenus.mockRejectedValueOnce(error);
    render(<InlineMenuBar />);
    await waitFor(() => expect(log).toHaveBeenCalledWith('[InlineMenuBar]', error));
    log.mockRestore();
  });
});

describe('editor keyboard navigation', () => {
  it('moves within bounds, recovers from missing selection and ignores reserved targets and modifiers', () => {
    const items = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
    const activate = vi.fn();
    const hook = renderHook(({ currentId }) => useEditorLeftPanelNav({ items, currentId, activate }), { initialProps: { currentId: null as string | null } });
    const panel = document.createElement('div');
    panel.setAttribute('data-shortcut-panel', 'slides');
    panel.setAttribute('role', 'grid');
    panel.setAttribute('data-shortcuts-scope', 'ignore');
    document.body.append(panel);
    expect(fireEvent.keyDown(document.body, { key: 'ArrowUp' })).toBe(true);
    expect(activate).not.toHaveBeenCalled();
    expect(fireEvent.keyDown(panel, { key: 'ArrowUp' })).toBe(false);
    expect(activate).toHaveBeenLastCalledWith('a', 0);
    hook.rerender({ currentId: 'a' });
    expect(fireEvent.keyDown(panel, { key: 'ArrowUp' })).toBe(true);
    fireEvent.keyDown(panel, { key: 'ArrowDown' });
    expect(activate).toHaveBeenLastCalledWith('b', 1);
    hook.rerender({ currentId: 'c' });
    expect(fireEvent.keyDown(panel, { key: 'ArrowDown' })).toBe(true);
    hook.rerender({ currentId: 'missing' });
    fireEvent.keyDown(panel, { key: 'ArrowDown' });
    expect(activate).toHaveBeenLastCalledWith('a', 0);
    const calls = activate.mock.calls.length;
    fireEvent.keyDown(panel, { key: 'ArrowDown', ctrlKey: true });
    fireEvent.keyDown(panel, { key: 'Enter' });
    const view = render(<><input aria-label="Search" /><button>Button</button><div data-shortcuts-scope="ignore"><span>Scoped</span></div></>);
    fireEvent.keyDown(screen.getByLabelText('Search'), { key: 'ArrowDown' });
    fireEvent.keyDown(screen.getByText('Button'), { key: 'ArrowDown' });
    fireEvent.keyDown(screen.getByText('Scoped'), { key: 'ArrowDown' });
    hook.rerender({ currentId: 'a' });
    fireEvent.keyDown(document.body, { key: 'ArrowDown' });
    hook.unmount();
    fireEvent.keyDown(document.body, { key: 'ArrowDown' });
    expect(activate).toHaveBeenCalledTimes(calls);
    view.unmount();
    panel.remove();
  });

  it('does nothing for an empty list', () => {
    const activate = vi.fn();
    renderHook(() => useEditorLeftPanelNav({ items: [], currentId: null, activate }));
    expect(fireEvent.keyDown(document.body, { key: 'ArrowDown' })).toBe(true);
    expect(activate).not.toHaveBeenCalled();
  });
});
