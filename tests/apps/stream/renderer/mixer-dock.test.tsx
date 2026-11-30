import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MixerChannel } from '../../../../apps/stream/renderer/docks/mixer-channel';
import { MixerDock, type MixerDockProps } from '../../../../apps/stream/renderer/docks/mixer-dock';
import { MIXER_LAYOUT_STORAGE_KEY } from '../../../../apps/stream/renderer/docks/mixer-menu';
import type { StreamSource } from '../../../../apps/stream/shared/desktop-api';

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
  const meterLevels = overrides.meterLevels ?? { mic: 0.5, desktop: 0.1 };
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
  it('marks mixer changes as staged only in Preview mode', () => {
    renderDock({ staged: true });
    expect(screen.getByText('STAGED').closest('[title]')).toHaveAttribute('title', 'Mixer changes are staged until this scene transitions to Program');

    cleanup();
    renderDock({ staged: false });
    expect(screen.queryByText('STAGED')).toBeNull();
  });

  it('renders an audio meter (role="meter") for each metered source', () => {
    renderDock();
    expect(screen.getAllByRole('meter')).toHaveLength(2);
  });

  it('keeps Studio faders separate and integrates the Live gain control into each meter', () => {
    renderDock({ studioMode: true });
    expect(screen.getByRole('meter', { name: 'Mic level' })).toBeInTheDocument();
    expect(screen.getByRole('slider', { name: 'Mic volume' })).toBeInTheDocument();
    expect(screen.queryByRole('slider', { name: 'Mic gain' })).toBeNull();
    const studioStrip = document.querySelector('[data-orientation="horizontal"]');
    expect(studioStrip).toHaveAttribute('data-fader', 'separate');
    expect(studioStrip).not.toHaveTextContent('100%');
    expect(studioStrip?.querySelector('[aria-hidden="true"] span')).toBeNull();

    cleanup();
    renderDock({ studioMode: false });
    expect(screen.getByRole('meter', { name: 'Mic level signal' })).toBeInTheDocument();
    expect(screen.getByRole('slider', { name: 'Mic level gain' })).toBeInTheDocument();
    expect(screen.queryByRole('slider', { name: 'Mic volume' })).toBeNull();
    const liveStrip = document.querySelector('[data-orientation="vertical"]');
    expect(liveStrip).toHaveAttribute('data-fader', 'on-meter');
    expect(liveStrip?.querySelector('[aria-hidden="true"] span')).toBeNull();
  });

  it('defaults to horizontal in Studio and vertical in Live when no layout is saved', () => {
    renderDock({ studioMode: true });
    expect(document.querySelector('[data-layout="horizontal"]')).not.toBeNull();

    cleanup();
    renderDock({ studioMode: false });
    expect(document.querySelector('[data-layout="vertical"]')).not.toBeNull();
  });

  it('skips sources with no entry in meterLevels', () => {
    renderDock({ meterLevels: { mic: 0.2 } });
    expect(screen.getAllByRole('meter')).toHaveLength(1);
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

  it('toggles Vertical Layout, persists it to localStorage, and switches the strip layout', async () => {
    renderDock({ studioMode: true });
    await openTitleMenu();

    fireEvent.click(screen.getByText('Vertical Layout'));
    await settle();

    expect(window.localStorage.getItem(MIXER_LAYOUT_STORAGE_KEY)).toBe('vertical');
    expect(document.querySelector('[data-layout="vertical"]')).not.toBeNull();

    await openTitleMenu();
    fireEvent.click(screen.getByText('Vertical Layout'));
    await settle();

    expect(window.localStorage.getItem(MIXER_LAYOUT_STORAGE_KEY)).toBe('horizontal');
    expect(document.querySelector('[data-layout="horizontal"]')).not.toBeNull();
  });

  it('restores a persisted vertical layout on mount', () => {
    window.localStorage.setItem(MIXER_LAYOUT_STORAGE_KEY, 'vertical');
    renderDock({ studioMode: true });
    expect(document.querySelector('[data-layout="vertical"]')).not.toBeNull();
  });

  it('keeps an explicit horizontal layout in Live mode', () => {
    window.localStorage.setItem(MIXER_LAYOUT_STORAGE_KEY, 'horizontal');
    renderDock({ studioMode: false });
    expect(document.querySelector('[data-layout="horizontal"]')).not.toBeNull();
  });

  it('toggles mute through onUpdateSourceSettings when onUpdateSourceAudio is absent', () => {
    const { onUpdateSourceSettings } = renderDock();
    fireEvent.click(screen.getByRole('button', { name: 'Mute Mic' }));
    expect(onUpdateSourceSettings).toHaveBeenCalledWith('mic', { volume: 1, muted: true });
  });

  it('prefers onUpdateSourceAudio over onUpdateSourceSettings when provided', () => {
    const onUpdateSourceAudio = vi.fn();
    const { onUpdateSourceSettings } = renderDock({ onUpdateSourceAudio });
    fireEvent.click(screen.getByRole('button', { name: 'Mute Mic' }));
    expect(onUpdateSourceAudio).toHaveBeenCalledWith('mic', { volume: 1, muted: true });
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
  it.each([
    ['horizontal', 'separate'],
    ['horizontal', 'on-meter'],
    ['vertical', 'separate'],
    ['vertical', 'on-meter'],
  ] as const)('renders the %s channel with a %s fader independent of studio mode', (orientation, fader) => {
    render(
      <MixerChannel
        source={makeSource('mic', { name: 'Mic' })}
        level={0.5}
        orientation={orientation}
        fader={fader}
        onVolumeChange={vi.fn()}
        onToggleMute={vi.fn()}
        onOpenMenu={vi.fn()}
      />,
    );
    expect(document.querySelector('[data-orientation]')).toHaveAttribute('data-orientation', orientation);
    expect(document.querySelector('[data-orientation]')).toHaveAttribute('data-fader', fader);
    expect(screen.queryByRole('slider', { name: 'Mic volume' }) !== null).toBe(fader === 'separate');
    expect(screen.queryByRole('slider', { name: 'Mic level gain' }) !== null).toBe(fader === 'on-meter');
  });
});
