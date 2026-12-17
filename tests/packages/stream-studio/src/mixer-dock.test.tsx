import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MixerChannel, type MixerChannelProps } from '../../../../packages/stream-studio/src/docks/mixer-channel';
import { MixerDock, type MixerDockProps } from '../../../../packages/stream-studio/src/docks/mixer-dock';
import { MIXER_LAYOUT_STORAGE_KEY } from '../../../../packages/stream-studio/src/docks/mixer-menu';
import type { StreamSource } from '@lumacast/stream-model';

afterEach(cleanup);
beforeEach(() => { window.localStorage.clear(); });

// Base UI's menu settles its floating position/open state asynchronously
// (mirrors tests/packages/ui/src/menu-entries.test.tsx).
async function settle() {
  await act(async () => {
    await new Promise((resolve) => { setTimeout(resolve, 50); });
  });
}

function makeSource(id: string, overrides: Partial<StreamSource> = {}): StreamSource {
  return {
    id,
    name: id,
    kind: 'microphone',
    visible: true,
    muted: false,
    volume: 1,
    transform: { x: 0, y: 0, width: 100, height: 100 },
    ...overrides,
  };
}

function renderDock(overrides: Partial<MixerDockProps> = {}) {
  const mic = makeSource('mic', { name: 'Mic' });
  const desktop = makeSource('desktop', { name: 'Desktop Audio', kind: 'desktop-audio' });
  const sources = overrides.sources ?? [mic, desktop];
  const meterLevels = overrides.meterLevels ?? { mic: { left: 0.5, right: 0.25 }, desktop: { left: 0.1, right: 0.1 } };
  const onHide = vi.fn();
  const onOpenSettings = vi.fn();
  const onUpdateSourceSettings = vi.fn();
  render(
    <MixerDock
      onHide={onHide}
      onOpenSettings={onOpenSettings}
      sources={sources}
      meterLevels={meterLevels}
      onUpdateSourceSettings={onUpdateSourceSettings}
      {...overrides}
    />,
  );
  return { sources, meterLevels, onHide, onOpenSettings, onUpdateSourceSettings };
}

async function openTitleMenu() {
  fireEvent.click(screen.getByRole('button', { name: 'Audio Mixer actions' }));
  await settle();
}

describe('MixerDock', () => {
  it('renders a left and a right meter for each metered source', () => {
    renderDock();
    expect(screen.getAllByRole('meter')).toHaveLength(4);
    expect(screen.getByRole('meter', { name: 'Mic left level' })).toBeInTheDocument();
    expect(screen.getByRole('slider', { name: 'Mic volume' })).toBeInTheDocument();
  });

  it('stands the channels up when no layout is saved', () => {
    renderDock();
    expect(document.querySelector('[data-layout="vertical"]')).not.toBeNull();
  });

  it('marks the channels outside Program as inactive', () => {
    renderDock({ activeSourceIds: new Set(['desktop']) });
    expect(screen.getByRole('meter', { name: 'Mic left level' })).toHaveAttribute('aria-valuetext', 'Inactive');
    expect(screen.getByRole('meter', { name: 'Desktop Audio left level' })).not.toHaveAttribute('aria-valuetext');
    expect(screen.getByText('Active')).toBeInTheDocument();
    expect(screen.getByText('Inactive')).toBeInTheDocument();
  });

  it('skips sources with no entry in meterLevels', () => {
    renderDock({ meterLevels: { mic: { left: 0.2, right: 0.2 } } });
    expect(screen.getAllByRole('meter')).toHaveLength(2);
  });

  it('shows the empty state when no sources have a meter level', () => {
    renderDock({ meterLevels: {} });
    expect(screen.queryAllByRole('meter')).toHaveLength(0);
    expect(screen.getByText(/microphone or capture source/i)).toBeInTheDocument();
  });

  it('opens the mixer actions menu from the title-row button without calling onOpenSettings', async () => {
    const { onOpenSettings } = renderDock();
    await openTitleMenu();

    expect(screen.getByRole('menu', { name: 'Audio Mixer actions' })).toBeInTheDocument();
    expect(screen.getByText('Advanced Audio Properties…')).toBeInTheDocument();
    expect(screen.getByText('Vertical Layout')).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Hide Audio Mixer' })).toBeInTheDocument();
    expect(onOpenSettings).not.toHaveBeenCalled();
  });

  it('hides the mixer from its existing actions menu', async () => {
    const { onHide } = renderDock();
    await openTitleMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Hide Audio Mixer' }));
    await settle();
    expect(onHide).toHaveBeenCalledOnce();
  });

  it('omits the hide action when the host cannot hide the mixer', async () => {
    renderDock({ onHide: undefined });
    await openTitleMenu();
    expect(screen.getByRole('menuitem', { name: 'Advanced Audio Properties…' })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'Hide Audio Mixer' })).not.toBeInTheDocument();
  });

  it('opens Advanced Audio Properties from the options menu', async () => {
    renderDock();
    await openTitleMenu();

    fireEvent.click(screen.getByText('Advanced Audio Properties…'));
    await settle();

    expect(screen.getByRole('dialog', { name: 'Advanced Audio Properties' })).toBeInTheDocument();
    expect(within(screen.getByRole('dialog')).getByText('Mic')).toBeInTheDocument();
  });

  it('passes allAudioSources to Advanced Audio Properties when provided, falling back to the active-scene sources otherwise', async () => {
    const hiddenSceneMic = makeSource('other-mic', { name: 'Other Scene Mic' });
    renderDock({ allAudioSources: [makeSource('mic', { name: 'Mic' }), hiddenSceneMic] });
    await openTitleMenu();
    fireEvent.click(screen.getByText('Advanced Audio Properties…'));
    await settle();

    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText('Mic')).toBeInTheDocument();
    expect(within(dialog).getByText('Other Scene Mic')).toBeInTheDocument();
  });

  it('toggles Vertical Layout, persists it and lays the channels down and back up', async () => {
    renderDock();
    await openTitleMenu();
    fireEvent.click(screen.getByText('Vertical Layout'));
    await settle();
    expect(window.localStorage.getItem(MIXER_LAYOUT_STORAGE_KEY)).toBe('horizontal');
    expect(document.querySelector('[data-layout="horizontal"]')).not.toBeNull();

    await openTitleMenu();
    fireEvent.click(screen.getByText('Vertical Layout'));
    await settle();
    expect(window.localStorage.getItem(MIXER_LAYOUT_STORAGE_KEY)).toBe('vertical');
    expect(document.querySelector('[data-layout="vertical"]')).not.toBeNull();
  });

  it('restores a saved horizontal layout', () => {
    window.localStorage.setItem(MIXER_LAYOUT_STORAGE_KEY, 'horizontal');
    renderDock();
    expect(document.querySelector('[data-layout="horizontal"]')).not.toBeNull();
  });

  it('toggles mute through onUpdateSourceSettings when onUpdateSourceAudio is absent', () => {
    const { onUpdateSourceSettings } = renderDock();
    fireEvent.click(screen.getByRole('button', { name: 'Mic output' }));
    expect(onUpdateSourceSettings).toHaveBeenCalledWith('mic', { volume: 1, muted: true });
  });

  it('prefers onUpdateSourceAudio over onUpdateSourceSettings when provided', () => {
    const onUpdateSourceAudio = vi.fn();
    const { onUpdateSourceSettings } = renderDock({ onUpdateSourceAudio });
    fireEvent.click(screen.getByRole('button', { name: 'Mic output' }));
    expect(onUpdateSourceAudio).toHaveBeenCalledWith('mic', { muted: true, audioMonitoring: 'off' });
    expect(onUpdateSourceSettings).not.toHaveBeenCalled();
  });

  it('opens a per-channel menu with Monitoring and Tracks submenus reflecting current state', async () => {
    renderDock({ sources: [makeSource('mic', { name: 'Mic', audioMonitoring: 'monitor-only', audioTracks: [1, 2] })] });
    fireEvent.click(screen.getByRole('button', { name: 'Mic options' }));
    await settle();

    expect(screen.getByRole('menu', { name: 'Mic options' })).toBeInTheDocument();
    expect(screen.queryByText('Filters')).not.toBeInTheDocument();

    fireEvent.click(screen.getByText('Monitoring'));
    await settle();
    const monitorOnly = screen.getByRole('menuitemcheckbox', { name: 'Monitor Only', checked: true });
    expect(monitorOnly.querySelector('svg')).not.toBeNull();
  });

  it('includes Filters in the per-channel menu only when onOpenSourceProperties is provided', async () => {
    const onOpenSourceProperties = vi.fn();
    renderDock({ onOpenSourceProperties });
    fireEvent.click(screen.getByRole('button', { name: 'Mic options' }));
    await settle();

    fireEvent.click(screen.getByText('Filters'));
    await settle();
    expect(onOpenSourceProperties).toHaveBeenCalledWith('mic');
  });

  it('includes Hide in the per-channel menu only when onHideSource is provided', async () => {
    const onHideSource = vi.fn();
    renderDock({ onHideSource });
    fireEvent.click(screen.getByRole('button', { name: 'Mic options' }));
    await settle();

    fireEvent.click(screen.getByText('Hide'));
    await settle();
    expect(onHideSource).toHaveBeenCalledWith('mic');
  });

  it('does not render Hide in the per-channel menu when onHideSource is absent', async () => {
    renderDock();
    fireEvent.click(screen.getByRole('button', { name: 'Mic options' }));
    await settle();
    expect(screen.queryByText('Hide')).not.toBeInTheDocument();
  });
});

describe('MixerChannel', () => {
  const channel = (overrides: Partial<MixerChannelProps> = {}) => {
    const handlers = { onVolumeChange: vi.fn(), onToggleOutput: vi.fn(), onToggleMonitor: vi.fn(), onOpenMenu: vi.fn() };
    render(<MixerChannel source={makeSource('mic', { name: 'Mic' })} level={{ left: 0.5, right: 0.5 }} orientation="vertical" active {...handlers} {...overrides} />);
    return handlers;
  };

  it.each(['horizontal', 'vertical'] as const)('puts the volume handle on the meter in a %s channel, with output and monitor controls', (orientation) => {
    const { onToggleOutput, onToggleMonitor, onVolumeChange } = channel({ orientation });
    expect(document.querySelector('[data-orientation]')).toHaveAttribute('data-orientation', orientation);
    expect(screen.getAllByRole('slider')).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Mic output' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'Mic monitor' })).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(screen.getByRole('button', { name: 'Mic output' }));
    fireEvent.click(screen.getByRole('button', { name: 'Mic monitor' }));
    fireEvent.keyDown(screen.getByRole('slider', { name: 'Mic volume' }), { key: 'ArrowDown' });
    expect(onToggleOutput).toHaveBeenCalledOnce();
    expect(onToggleMonitor).toHaveBeenCalledOnce();
    expect(onVolumeChange).toHaveBeenCalledOnce();
  });

  it('greys the meter of a muted channel and keeps its volume', () => {
    channel({ source: makeSource('mic', { name: 'Mic', muted: true, volume: 0.5 }) });
    expect(screen.getByRole('meter', { name: 'Mic left level' })).toHaveAttribute('aria-valuetext', 'Inactive');
    expect(screen.getByRole('button', { name: 'Mic output' })).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByText('−6.0 dB')).toBeInTheDocument();
  });

  it('shows a channel turned all the way down as minus infinity', () => {
    channel({ source: makeSource('mic', { name: 'Mic', volume: 0 }) });
    expect(screen.getByText('−∞ dB')).toBeInTheDocument();
  });
});
