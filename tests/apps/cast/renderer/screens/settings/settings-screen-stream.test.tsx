import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';

// The Settings navigation: entries under labelled groups, each opening its own tab, and the outlet (where the Stream
// host draws the page) present only on a Stream tab.

const fakes = vi.hoisted(() => ({
  tab: 'appearance' as string,
  setSettingsTab: vi.fn(),
}));

vi.mock('@renderer/contexts/workbench-context', () => ({
  useWorkbench: () => ({ state: { settingsTab: fakes.tab }, actions: { setSettingsTab: fakes.setSettingsTab } }),
}));
vi.mock('@renderer/components/layout/panel-split/split-panel', () => {
  const Panel = ({ children }: { children: React.ReactNode }) => <div>{children}</div>;
  const Segment = ({ children }: { children: React.ReactNode }) => <div>{children}</div>;
  return { SplitPanel: { Panel, Segment } };
});
vi.mock('../../../../../../apps/cast/renderer/screens/settings/appearance-settings-panel', () => ({ AppearanceSettingsPanel: () => <div data-testid="panel-appearance" /> }));
vi.mock('../../../../../../apps/cast/renderer/screens/settings/media-library-settings-panel', () => ({ MediaLibrarySettingsPanel: () => <div /> }));
vi.mock('../../../../../../apps/cast/renderer/screens/settings/agent-settings-panel', () => ({ AgentSettingsPanel: () => <div /> }));
vi.mock('../../../../../../apps/cast/renderer/features/observability', () => ({ ObservabilityPanel: () => <div /> }));
vi.mock('../../../../../../apps/cast/renderer/features/playback', () => ({ OutputSettingsPanel: () => <div data-testid="panel-output" /> }));
vi.mock('../../../../../../apps/cast/renderer/features/assets', () => ({ OverlaySettingsPanel: () => <div /> }));
vi.mock('../../../../../../apps/cast/renderer/features/items', () => ({ ImportExportPanel: () => <div /> }));

import { SettingsScreen } from '../../../../../../apps/cast/renderer/screens/settings/page';

afterEach(() => {
  cleanup();
  fakes.tab = 'appearance';
  fakes.setSettingsTab.mockClear();
});

describe('SettingsScreen navigation', () => {
  it('lists every page once, under labelled groups', () => {
    render(<SettingsScreen />);
    const nav = screen.getByRole('navigation', { name: 'Settings' });
    const groups = within(nav).getAllByRole('group').map((group) => [
      document.getElementById(group.getAttribute('aria-labelledby')!)!.textContent,
      within(group).getAllByRole('button').map((button) => button.textContent),
    ]);
    expect(groups).toEqual([
      ['Preferences', ['Appearance', 'Hotkeys']],
      ['Production', ['Outputs', 'Overlays', 'Media']],
      ['Stream', ['Channels', 'Encoding', 'Recording', 'Video', 'Audio', 'Advanced']],
      ['Agentic', ['Assistant']],
      ['System', ['Import & Export', 'Observability']],
    ]);
  });

  it('opens the Stream hotkeys page from Preferences', () => {
    render(<SettingsScreen />);
    fireEvent.click(within(screen.getByRole('group', { name: 'Preferences' })).getByRole('button', { name: 'Hotkeys' }));
    expect(fakes.setSettingsTab).toHaveBeenCalledWith('stream-hotkeys');
  });

  it('opens a Stream tab from its entry', () => {
    render(<SettingsScreen />);
    fireEvent.click(screen.getByRole('button', { name: 'Recording' }));
    expect(fakes.setSettingsTab).toHaveBeenCalledWith('stream-recording');
    fireEvent.click(screen.getByRole('button', { name: 'Channels' }));
    expect(fakes.setSettingsTab).toHaveBeenCalledWith('stream-channels');
  });

  it('marks only the open Stream tab as selected', () => {
    fakes.tab = 'stream-audio';
    render(<SettingsScreen />);
    const group = screen.getByRole('group', { name: 'Stream' });
    const selected = within(group).getAllByRole('button').filter((button) => button.getAttribute('aria-pressed') === 'true' || button.getAttribute('aria-current') !== null || button.hasAttribute('data-selected'));
    expect(selected.map((button) => button.textContent)).toEqual(['Audio']);
  });

  it('renders the Stream outlet on a Stream tab and none on LumaCast\'s own tabs', () => {
    const view = render(<SettingsScreen />);
    expect(document.querySelector('[data-stream-settings-outlet]')).toBeNull();
    expect(screen.getByTestId('panel-appearance')).not.toBeNull();

    fakes.tab = 'stream-video';
    view.rerender(<SettingsScreen />);
    expect(document.querySelector('[data-stream-settings-outlet]')).not.toBeNull();
    expect(screen.queryByTestId('panel-appearance')).toBeNull();
    expect(screen.queryByTestId('panel-output')).toBeNull();
  });
});
