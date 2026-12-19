// @vitest-environment jsdom
import { useState } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WorkbenchProvider, useWorkbench } from '../../../apps/cast/renderer/contexts/workbench-context';
import type { WorkbenchMode } from '../../../apps/cast/renderer/types/ui';
import { AppToolbar } from '../../../apps/cast/renderer/features/workbench/app-toolbar';
import { InlineMenuBar } from '../../../apps/cast/renderer/features/workbench/inline-menu-bar';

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
