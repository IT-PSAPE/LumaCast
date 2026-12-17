import { useRef, useState, type CSSProperties, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react';
import { DotsThree, Waveform } from '@phosphor-icons/react';
import { Badge, EmptyState, Label, PointContextMenu, Panel, Button, cn, usePointContextMenu, type MenuEntry } from '@lumacast/ui';
import { MixerChannel } from './mixer-channel';
import { AdvancedAudioDialog } from '../dialogs/advanced-audio-dialog';
import { buildMixerMenu, parseMixerLayout, MIXER_LAYOUT_STORAGE_KEY, type MixerLayout } from './mixer-menu';
import { AUDIO_TRACKS, type AudioMonitoring, type AudioTrack, type StreamSource } from '@lumacast/stream-model';

type AudioPatch = Partial<Pick<StreamSource, 'volume' | 'muted' | 'balance' | 'audioMonitoring' | 'audioTracks'>>;

export interface MixerDockProps {
  style?: CSSProperties;
  /** Rule on the trailing edge between neighbouring docks. Default `end`; the last dock passes `none`. */
  divider?: 'none' | 'end';
  resizer?: ReactNode;
  onHide: () => void;
  /** No longer called by this dock — the title-row button now opens a mixer options menu instead of global settings. Kept so callers can pass their existing handler unchanged. */
  onOpenSettings: (event: ReactMouseEvent<HTMLButtonElement>) => void;
  sources: StreamSource[];
  meterLevels: Record<string, number>;
  onUpdateSourceSettings: (sourceId: string, settings: Pick<StreamSource, 'volume' | 'muted'>) => void;
  /** Every audio-capable source in the project, for Advanced Audio Properties. Falls back to `sources` (active-scene only) when omitted. */
  allAudioSources?: StreamSource[];
  /** Preferred handler for any audio attribute change (volume, mute, balance, monitoring, tracks). When omitted, only volume/mute changes fall back to `onUpdateSourceSettings`; balance/monitoring/track changes are not applied. */
  onUpdateSourceAudio?: (sourceId: string, patch: AudioPatch) => void;
  /** Opens the source's properties/filters. When omitted, the per-channel menu's "Filters" item is left out. */
  onOpenSourceProperties?: (sourceId: string) => void;
  /** Hides the source from the mixer (not the scene). When omitted, the per-channel menu's "Hide" item is left out. */
  onHideSource?: (sourceId: string) => void;
  /** Marks mixer edits as staged until the Preview scene transitions to Program. */
  staged?: boolean;
  /** Studio keeps the fader separate; Live integrates it into the meter. */
  studioMode?: boolean;
  /**
   * Draws the dock inside the host's own panel instead of this dock's chrome: it receives the options button, the
   * channels and the menus and dialog they open. Left out, the dock draws its own header.
   */
  chrome?: (parts: MixerDockParts) => ReactNode;
}

/** The pieces of a mixer a host can place in its own panel. `overlays` must be rendered once, next to the body. */
export interface MixerDockParts {
  menuButton: ReactNode;
  body: ReactNode;
  overlays: ReactNode;
}

const CHANNEL_MONITORING_OPTIONS: ReadonlyArray<{ value: AudioMonitoring; label: string }> = [
  { value: 'off', label: 'Off' },
  { value: 'monitor-only', label: 'Monitor Only' },
  { value: 'monitor-and-output', label: 'Monitor and Output' },
];

function buildChannelMenu(source: StreamSource, handlers: {
  onOpenProperties?: () => void;
  onSetMonitoring: (monitoring: AudioMonitoring) => void;
  onToggleTrack: (track: AudioTrack) => void;
  onHide?: () => void;
}): MenuEntry[] {
  const monitoring = source.audioMonitoring ?? 'off';
  const tracks = source.audioTracks ?? [1];
  const entries: MenuEntry[] = [];

  if (handlers.onOpenProperties) {
    entries.push({ id: 'channel.filters', label: 'Filters', onSelect: handlers.onOpenProperties });
  }

  entries.push({
    id: 'channel.monitoring',
    label: 'Monitoring',
    children: CHANNEL_MONITORING_OPTIONS.map((option) => ({
      id: `channel.monitoring.${option.value}`,
      label: option.label,
      checked: monitoring === option.value,
      onSelect: () => handlers.onSetMonitoring(option.value),
    })),
  });

  entries.push({
    id: 'channel.tracks',
    label: 'Tracks',
    children: AUDIO_TRACKS.map((track) => ({
      id: `channel.tracks.${track}`,
      label: `Track ${track}`,
      checked: tracks.includes(track),
      onSelect: () => handlers.onToggleTrack(track),
    })),
  });

  if (handlers.onHide) {
    entries.push({ separator: true }, { id: 'channel.hide', label: 'Hide', onSelect: handlers.onHide });
  }

  return entries;
}

function readStoredLayout(): MixerLayout | null {
  try {
    const storedLayout = window.localStorage.getItem(MIXER_LAYOUT_STORAGE_KEY);
    return storedLayout === null ? null : parseMixerLayout(storedLayout);
  } catch {
    return null;
  }
}

export function MixerDock({
  style,
  divider = 'end',
  resizer,
  onHide,
  sources,
  meterLevels,
  onUpdateSourceSettings,
  allAudioSources,
  onUpdateSourceAudio,
  onOpenSourceProperties,
  onHideSource,
  staged = false,
  studioMode = staged,
  chrome,
}: MixerDockProps) {
  const [layoutPreference, setLayoutPreference] = useState<MixerLayout | null>(readStoredLayout);
  const layout = layoutPreference ?? (studioMode ? 'horizontal' : 'vertical');
  // Studio keeps the fader separate and Live integrates it into the meter, in either orientation.
  const fader = studioMode ? 'separate' : 'on-meter';
  const [advancedAudioOpen, setAdvancedAudioOpen] = useState(false);
  const [activeChannelId, setActiveChannelId] = useState<string | null>(null);
  const titleMenu = usePointContextMenu();
  const channelMenu = usePointContextMenu();
  const titleMenuButtonRef = useRef<HTMLButtonElement | null>(null);

  const meteredSources = sources.filter((source) => meterLevels[source.id] !== undefined);
  const audioSourcesForDialog = allAudioSources ?? sources;

  const updateAudio = (sourceId: string, patch: AudioPatch) => {
    if (onUpdateSourceAudio) {
      onUpdateSourceAudio(sourceId, patch);
      return;
    }
    if (patch.volume === undefined && patch.muted === undefined) return;
    const source = sources.find((item) => item.id === sourceId) ?? audioSourcesForDialog.find((item) => item.id === sourceId);
    if (!source) return;
    onUpdateSourceSettings(sourceId, { volume: patch.volume ?? source.volume, muted: patch.muted ?? source.muted });
  };

  const toggleLayout = () => {
    setLayoutPreference((previous) => {
      const current = previous ?? (studioMode ? 'horizontal' : 'vertical');
      const next: MixerLayout = current === 'horizontal' ? 'vertical' : 'horizontal';
      try { window.localStorage.setItem(MIXER_LAYOUT_STORAGE_KEY, next); } catch { /* ignore */ }
      return next;
    });
  };

  const openTitleMenu = (event: ReactMouseEvent<HTMLButtonElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    titleMenu.show({ clientX: rect.left, clientY: rect.bottom, preventDefault: () => event.preventDefault() });
  };

  const openChannelMenu = (event: ReactMouseEvent<HTMLButtonElement>, sourceId: string) => {
    const rect = event.currentTarget.getBoundingClientRect();
    setActiveChannelId(sourceId);
    channelMenu.show({ clientX: rect.left, clientY: rect.bottom, preventDefault: () => event.preventDefault() });
  };

  const titleMenuEntries: MenuEntry[] = [
    ...buildMixerMenu({
      layout,
      onToggleLayout: toggleLayout,
      onOpenAdvancedAudio: () => setAdvancedAudioOpen(true),
    }),
    { separator: true },
    { id: 'dock.hide', label: 'Hide Audio Mixer', onSelect: onHide },
  ];

  const activeChannelSource = meteredSources.find((source) => source.id === activeChannelId) ?? null;
  const channelMenuEntries = activeChannelSource ? buildChannelMenu(activeChannelSource, {
    onOpenProperties: onOpenSourceProperties ? () => onOpenSourceProperties(activeChannelSource.id) : undefined,
    onSetMonitoring: (monitoring) => updateAudio(activeChannelSource.id, { audioMonitoring: monitoring }),
    onToggleTrack: (track) => {
      const tracks = activeChannelSource.audioTracks ?? [1];
      const next = tracks.includes(track) ? tracks.filter((value) => value !== track) : [...tracks, track].sort((a, b) => a - b);
      updateAudio(activeChannelSource.id, { audioTracks: next });
    },
    onHide: onHideSource ? () => onHideSource(activeChannelSource.id) : undefined,
  }) : [];

  const menuButton = (
    <Button.Icon ref={titleMenuButtonRef} variant="ghost" size="md" label="Audio Mixer actions" aria-haspopup="menu" aria-expanded={titleMenu.open} onClick={openTitleMenu}>
      <DotsThree className="size-icon-sm" />
    </Button.Icon>
  );
  const body = meteredSources.length === 0
    ? (
      <EmptyState.Root>
        <EmptyState.Icon><Waveform className="size-icon-md" /></EmptyState.Icon>
        <EmptyState.Description>Add a microphone or capture source with system audio.</EmptyState.Description>
      </EmptyState.Root>
    )
    : <div data-layout={layout} className={cn('flex min-h-0 flex-1 gap-1 overflow-auto p-1', layout === 'horizontal' && 'flex-col items-stretch overflow-x-hidden overflow-y-auto')}>{meteredSources.map((source) => (
      <MixerChannel
        key={source.id}
        source={source}
        level={meterLevels[source.id] ?? 0}
        orientation={layout}
        fader={fader}
        // Live while dragging; the parent applies and persists each step (no separate commit hook).
        onVolumeChange={(volume) => updateAudio(source.id, { volume, muted: false })}
        onToggleMute={() => updateAudio(source.id, { volume: source.volume, muted: !source.muted })}
        onOpenMenu={(event) => openChannelMenu(event, source.id)}
      />
    ))}</div>;
  const overlays = <>
    <PointContextMenu
      open={titleMenu.open}
      position={titleMenu.position}
      entries={titleMenuEntries}
      label="Audio Mixer actions"
      onClose={titleMenu.close}
    />
    <PointContextMenu
      open={channelMenu.open}
      position={channelMenu.position}
      entries={channelMenuEntries}
      label={activeChannelSource ? `${activeChannelSource.name} options` : 'Channel options'}
      onClose={channelMenu.close}
    />
    {advancedAudioOpen && (
      <AdvancedAudioDialog
        sources={audioSourcesForDialog}
        onUpdate={updateAudio}
        onClose={() => setAdvancedAudioOpen(false)}
        openerRef={titleMenuButtonRef}
      />
    )}
  </>;

  if (chrome) return <>{chrome({ menuButton, body, overlays })}</>;

  return (
    <Panel density="compact" divider={divider} className="relative row-start-1 mixer-dock" style={style}>
      <Panel.Header data-dock-handle className="cursor-grab select-none">
        <Panel.HeaderContent>
          <Waveform />
          <Label.sm tone="primary">Audio Mixer</Label.sm>
          {staged && <span className="shrink-0" title="Mixer changes are staged until this scene transitions to Program"><Badge size="sm" tone="brand" shape="box">STAGED</Badge></span>}
        </Panel.HeaderContent>
        <Panel.HeaderActions>{menuButton}</Panel.HeaderActions>
      </Panel.Header>
      <Panel.Body className="flex flex-col">{body}</Panel.Body>
      {overlays}
      {resizer}
    </Panel>
  );
}
