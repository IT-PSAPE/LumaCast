// @vitest-environment jsdom
import { useState } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WorkbenchProvider, useWorkbench } from '../../../apps/cast/renderer/contexts/workbench-context';
import type { WorkbenchMode } from '../../../apps/cast/renderer/types/ui';
import { AppToolbar } from '../../../apps/cast/renderer/features/workbench/app-toolbar';
import { ApplicationMenuButton } from '../../../apps/cast/renderer/features/workbench/application-menu-button';

const fixture = vi.hoisted(() => ({
  platform: 'linux', popup: vi.fn(), toggle: vi.fn(),
  selected: null as string | null,
  visible: new Set(['show-left', 'show-bottom', 'show-right']),
}));
vi.mock('@renderer/runtime/cast-gateway', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../apps/cast/renderer/runtime/cast-gateway')>(),
  castApi: { get platform() { return fixture.platform; }, popupInlineWindowMenu: fixture.popup },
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
  fixture.platform = 'linux';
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
  }, 20000);

  it.each(['win32', 'linux'])('uses one caption-safe application menu on %s', (platform) => {
    fixture.platform = platform;
    render(<WorkbenchProvider><AppToolbar onOpenCommandPalette={vi.fn()} /></WorkbenchProvider>);
    expect(screen.getByRole('banner').dataset.platform).toBe(platform);
    const menu = screen.getByRole('button', { name: 'Application menu' });
    expect(menu.getAttribute('aria-haspopup')).toBe('menu');
    expect(menu.closest('[data-slot="start"]')?.firstElementChild).toBe(menu);
    expect(screen.queryByRole('button', { name: /^(File|View|Playback|Window|Help)$/ })).toBeNull();
    expect(screen.getAllByRole('button', { name: 'Edit' })).toHaveLength(1);
  });

  it('keeps the native macOS menu and traffic-light inset', () => {
    fixture.platform = 'darwin';
    render(<WorkbenchProvider><AppToolbar onOpenCommandPalette={vi.fn()} /></WorkbenchProvider>);
    expect(screen.getByRole('banner').dataset.platform).toBe('darwin');
    expect(screen.getByRole('banner').style.paddingLeft).toBe('78px');
    expect(screen.queryByRole('button', { name: 'Application menu' })).toBeNull();
    expect(screen.getByText('⌘K')).toBeTruthy();
  });

  it('opens the entire native menu once at the button and preserves the editing target', async () => {
    let finish!: () => void;
    fixture.popup.mockReturnValueOnce(new Promise<void>((resolve) => { finish = resolve; }));
    render(<><input aria-label="Editor" /><ApplicationMenuButton /></>);
    const editor = screen.getByRole('textbox');
    const button = screen.getByRole('button', { name: 'Application menu' });
    vi.spyOn(button, 'getBoundingClientRect').mockReturnValue({ left: 8, bottom: 32 } as DOMRect);
    editor.focus();
    expect(fireEvent.mouseDown(button)).toBe(false);
    button.focus();
    fireEvent.click(button);
    expect(document.activeElement).toBe(editor);
    expect(fixture.popup).toHaveBeenCalledWith('application-menu', { x: 8, y: 34 });
    expect(button.getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(button);
    expect(fixture.popup).toHaveBeenCalledOnce();
    await act(async () => finish());
    expect(button.getAttribute('aria-expanded')).toBe('false');
  });

  it('resets the button after a failed menu request and allows retry', async () => {
    const error = new Error('Menu unavailable');
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      fixture.popup.mockRejectedValueOnce(error);
      render(<ApplicationMenuButton />);
      const button = screen.getByRole('button', { name: 'Application menu' });
      fireEvent.click(button);
      await waitFor(() => expect(log).toHaveBeenCalledWith('[castApi] Open application menu failed', error));
      expect(button.getAttribute('aria-expanded')).toBe('false');
      await act(async () => { fireEvent.click(button); });
      expect(fixture.popup).toHaveBeenCalledTimes(2);
    } finally { log.mockRestore(); }
  });
});
