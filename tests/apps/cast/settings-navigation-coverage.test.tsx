// @vitest-environment jsdom
import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SettingsScreen } from '@renderer/screens/settings/page';
import { MediaLibrarySettingsPanel } from '@renderer/screens/settings/media-library-settings-panel';

const mocks = vi.hoisted(() => ({ confirm: vi.fn(), reclaim: vi.fn(), theme: 'system' as 'light' | 'dark' | 'system' }));
vi.mock('@renderer/contexts/workbench-context', async () => {
  const react = await import('react');
  let settingsTab = 'appearance';
  const listeners = new Set<() => void>();
  const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
  const getTab = () => settingsTab;
  const setSettingsTab = (tab: string) => { settingsTab = tab; listeners.forEach((listener) => listener()); };
  return { useWorkbench: () => {
    const tab = react.useSyncExternalStore(subscribe, getTab, getTab);
    return { state: { settingsTab: tab }, actions: { setSettingsTab } };
  } };
});
vi.mock('@renderer/contexts/app-context', async () => {
  const react = await import('react');
  return { useTheme: () => {
    const [themeMode, setThemeMode] = react.useState(mocks.theme);
    return { state: { themeMode }, actions: { setThemeMode } };
  } };
});
vi.mock('@renderer/runtime/cast-gateway', () => ({ castApi: { reclaimMediaLibrary: mocks.reclaim } }));
vi.mock('@lumacast/ui', async (importOriginal) => ({
  ...await importOriginal<typeof import('@lumacast/ui')>(), useConfirm: () => mocks.confirm,
}));
vi.mock('@renderer/components/layout/panel-split/split-panel', () => ({
  SplitPanel: {
    Panel: ({ children }: { children: ReactNode }) => <div>{children}</div>,
    Segment: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  },
}));
vi.mock('@renderer/screens/settings/agent-settings-panel', () => ({ AgentSettingsPanel: () => <p>Assistant panel</p> }));
vi.mock('@renderer/screens/settings/account-settings-panel', () => ({ AccountSettingsPanel: () => <p>Account panel</p> }));
vi.mock('@renderer/features/observability', () => ({ ObservabilityPanel: () => <p>Observability panel</p> }));
vi.mock('@renderer/features/outputs', () => ({ OutputSettingsPanel: () => <p>Outputs panel</p> }));
vi.mock('@renderer/features/assets', () => ({ OverlaySettingsPanel: () => <p>Overlays panel</p> }));
vi.mock('@renderer/features/items', () => ({ ImportExportPanel: () => <p>Transfer panel</p> }));
vi.mock('@renderer/features/stream-settings', async () => ({
  ...await import('@renderer/features/stream-settings/settings-pages'),
  StreamSettingsOutlet: () => <p>Stream settings panel</p>,
}));

beforeEach(() => {
  mocks.confirm.mockReset().mockResolvedValue(true);
  mocks.reclaim.mockReset().mockResolvedValue({ removedFiles: 0, freedBytes: 0 });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe('settings navigation', () => {
  it('selects themes and opens every settings destination', () => {
    render(<SettingsScreen />);
    const nav = screen.getByRole('navigation', { name: 'Settings' });
    expect(within(nav).queryByText('Hotkeys')).toBeNull();
    expect(screen.getByRole('radio', { name: 'System' }).hasAttribute('checked')).toBe(true);
    fireEvent.click(screen.getByRole('radio', { name: 'Dark' }));
    expect((screen.getByRole('radio', { name: 'Dark' }) as HTMLInputElement).checked).toBe(true);
    for (const [tab, content] of [
      ['Account', 'Account panel'], ['Shortcuts', 'Keyboard shortcuts'], ['Outputs', 'Outputs panel'], ['Overlays', 'Overlays panel'], ['Media', 'Reclaim unused media'],
      ['Assistant', 'Assistant panel'], ['Import & Export', 'Transfer panel'], ['Observability', 'Observability panel'],
      ['Channels', 'Stream settings panel'], ['Encoding', 'Stream settings panel'],
      ['Recording', 'Stream settings panel'], ['Video', 'Stream settings panel'], ['Audio', 'Stream settings panel'],
      ['Advanced', 'Stream settings panel'],
    ]) {
      fireEvent.click(within(nav).getByText(tab, { exact: true }));
      expect(screen.getByText(content)).toBeTruthy();
    }
    fireEvent.click(within(nav).getByText('Appearance'));
    expect(screen.getByRole('radiogroup', { name: 'Theme' })).toBeTruthy();
  });
});

describe('media library reclamation', () => {
  it('honors cancellation, reports removals and recovers from failures', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.confirm.mockResolvedValueOnce(false);
    render(<MediaLibrarySettingsPanel />);
    const reclaim = screen.getByRole('button', { name: 'Reclaim unused media' });
    fireEvent.click(reclaim); await act(async () => {});
    expect(mocks.reclaim).not.toHaveBeenCalled();
    fireEvent.click(reclaim); await act(async () => {});
    expect(screen.getByText('Nothing to reclaim')).toBeTruthy();
    mocks.reclaim.mockResolvedValueOnce({ removedFiles: 1, freedBytes: 1024 }).mockResolvedValueOnce({ removedFiles: 2, freedBytes: 2048 })
      .mockRejectedValueOnce(new Error('Disk unavailable'));
    fireEvent.click(reclaim); await act(async () => {});
    expect(screen.getByText(/Removed 1 file, freed/)).toBeTruthy();
    fireEvent.click(reclaim); await act(async () => {});
    expect(screen.getByText(/Removed 2 files, freed/)).toBeTruthy();
    fireEvent.click(reclaim); await act(async () => {});
    expect(screen.getByText('Could not reclaim unused media.')).toBeTruthy();
    expect(error).toHaveBeenCalledWith('[MediaLibrarySettingsPanel] Failed to reclaim unused media:', expect.any(Error));
    expect(mocks.confirm).toHaveBeenCalledWith(expect.objectContaining({ tone: 'danger', confirmLabel: 'Reclaim' }));
  });

  it('disables reclamation while the operation is pending', async () => {
    let finish!: (value: { removedFiles: number; freedBytes: number }) => void;
    mocks.reclaim.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    render(<MediaLibrarySettingsPanel />);
    fireEvent.click(screen.getByRole('button', { name: 'Reclaim unused media' }));
    await act(async () => {});
    expect(screen.getByRole('button', { name: 'Reclaiming…' }).hasAttribute('disabled')).toBe(true);
    await act(async () => { finish({ removedFiles: 0, freedBytes: 0 }); });
    expect(screen.getByText('Nothing to reclaim')).toBeTruthy();
  });
});
