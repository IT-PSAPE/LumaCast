import { useRef, useState, type CSSProperties, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react';
import { AudioLines, MoreHorizontal, Settings2, Volume2, VolumeX } from 'lucide-react';
import { Badge, EmptyState, AudioMeter, VolumeMeter, Label, Field, PointContextMenu, Panel, Button, Slider, Tooltip, usePointContextMenu, type MenuEntry } from '@lumacast/ui';
import { sourceIcon } from '../source/source-ui';
import { METER_FLOOR_DB, METER_ZONES, linearToDb, updatePeakHold, type MeterZoneTone, type PeakHoldState } from '../audio/audio-meter-model';
import { AdvancedAudioDialog } from '../dialogs/advanced-audio-dialog';
import { buildMixerMenu, parseMixerLayout, MIXER_LAYOUT_STORAGE_KEY, type MixerLayout } from './mixer-menu';
import { STREAM_DOCK_ACTIONS_CLASS, STREAM_DOCK_HEADER_CLASS } from './dock-header';
import { AUDIO_TRACKS, type AudioMonitoring, type AudioTrack, type StreamSource } from '../../shared/desktop-api';
import './mixer-dock.css';

// `AudioMeter` is memoised, so these live at module scope: an inline array would be a new reference
// on every render and make every channel re-render at the 80ms capture rate.
const ZONE_TONES: Record<MeterZoneTone, 'success' | 'warning' | 'error'> = { ok: 'success', warn: 'warning', hot: 'error' };
const METER_BANDS = METER_ZONES.map((zone) => ({ from: zone.fromDb, tone: ZONE_TONES[zone.tone] }));
type AudioPatch = Partial<Pick<StreamSource, 'volume' | 'muted' | 'balance' | 'audioMonitoring' | 'audioTracks'>>;

export interface MixerDockProps {
  style?: CSSProperties;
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
}: MixerDockProps) {
  const [layoutPreference, setLayoutPreference] = useState<MixerLayout | null>(readStoredLayout);
  const layout = layoutPreference ?? (studioMode ? 'horizontal' : 'vertical');
  const [advancedAudioOpen, setAdvancedAudioOpen] = useState(false);
  const [activeChannelId, setActiveChannelId] = useState<string | null>(null);
  const titleMenu = usePointContextMenu();
  const channelMenu = usePointContextMenu();
  const titleMenuButtonRef = useRef<HTMLButtonElement | null>(null);
  const peakHoldsRef = useRef<Record<string, PeakHoldState>>({});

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

  // Frame-rate independent: safe to recompute every render (see `updatePeakHold`'s doc comment).
  const now = performance.now();
  const meteredSourceIds = new Set(meteredSources.map((source) => source.id));
  for (const id of Object.keys(peakHoldsRef.current)) {
    if (!meteredSourceIds.has(id)) delete peakHoldsRef.current[id];
  }
  for (const source of meteredSources) {
    const levelDb = linearToDb(meterLevels[source.id] ?? 0);
    peakHoldsRef.current[source.id] = updatePeakHold(peakHoldsRef.current[source.id] ?? null, levelDb, now);
  }

  return (
    <Panel density="compact" className="dock mixer-dock" style={style}>
      <Panel.Header data-dock-handle className={STREAM_DOCK_HEADER_CLASS}>
        <Panel.HeaderContent className="stream-dock-header__title flex min-w-0 items-center gap-1 overflow-visible whitespace-normal">
          <span aria-hidden="true" className="inline-flex size-6 shrink-0 items-center justify-center text-tertiary [&>svg]:size-4"><AudioLines /></span>
          <Label.xs className="stream-dock-header__title-text min-w-0 shrink truncate text-primary">Audio Mixer</Label.xs>
          {staged && <span className="stream-dock-header__title-suffix shrink-0" title="Mixer changes are staged until this scene transitions to Program"><Badge size="sm" tone="brand" shape="box">STAGED</Badge></span>}
        </Panel.HeaderContent>
        <Panel.HeaderActions className={STREAM_DOCK_ACTIONS_CLASS}>
          <Button.Icon ref={titleMenuButtonRef} variant="ghost" size="md" label="Audio Mixer actions" aria-haspopup="menu" aria-expanded={titleMenu.open} onClick={openTitleMenu}>
          <MoreHorizontal size={16} />
          </Button.Icon>
        </Panel.HeaderActions>
      </Panel.Header>
      <Panel.Body className="flex flex-col">{meteredSources.length === 0
        ? (
          <EmptyState.Root>
            <EmptyState.Icon><AudioLines size={20} /></EmptyState.Icon>
            <EmptyState.Description>Add a microphone or capture source with system audio.</EmptyState.Description>
          </EmptyState.Root>
        )
        : <div className={`mixer-strips mixer-strips--${layout}`}>{meteredSources.map((source) => {
          const peak = peakHoldsRef.current[source.id] ?? { peakDb: METER_FLOOR_DB, heldUntil: 0 };
          const levelDb = linearToDb(meterLevels[source.id] ?? 0);
          const volumePercent = Math.round(source.volume * 100);
          const displayedVolume = source.muted ? 0 : volumePercent;
          const dbLabel = source.muted ? 'Muted' : `${Math.round(linearToDb(source.volume) * 10) / 10} dB`;
          // Live while dragging; the parent applies and persists each step (no separate commit hook).
          const onVolumeChange = (value: number) => {
            updateAudio(source.id, { volume: value / 100, muted: false });
          };
          const muteButton = (
            <Tooltip content={source.muted ? 'Unmute' : 'Mute'}><Button.Icon
              variant="ghost"
              size="xs"
              pressed={source.muted}
              label={`Mute ${source.name}`}
              onClick={() => updateAudio(source.id, { volume: source.volume, muted: !source.muted })}
            >
              {source.muted ? <VolumeX /> : <Volume2 />}
            </Button.Icon></Tooltip>
          );
          const gearButton = (
            <Button.Icon variant="ghost" size="xs" label={`${source.name} options`} onClick={(event) => openChannelMenu(event, source.id)}>
              <Settings2 />
            </Button.Icon>
          );
          const channelActions = <div className="mixer-strip-controls">{muteButton}{gearButton}</div>;

          if (layout === 'vertical') {
            return (
              <div className="mixer-strip mixer-strip--vertical" key={source.id}>
                <Label.xs className="mixer-strip-db" tone="muted">{dbLabel}</Label.xs>
                <div className="mixer-strip-visual">
                  {studioMode ? (
                    <>
                      <AudioMeter orientation="vertical" size="sm" fill="banded" smoothing={80} zoneGap={1} min={METER_FLOOR_DB} max={0} zones={METER_BANDS} value={levelDb} peak={peak.peakDb} label={`${source.name} level`} />
                      <Field className="mixer-fader mixer-fader--vertical" labelPlacement="hidden">
                        <Field.Label>{source.name} volume</Field.Label>
                        <Slider orientation="vertical" size="sm" min={0} max={200} value={displayedVolume} onValueChange={onVolumeChange} />
                      </Field>
                    </>
                  ) : (
                    <VolumeMeter orientation="vertical" size="sm" fill="banded" smoothing={80} zoneGap={1} min={METER_FLOOR_DB} max={0} zones={METER_BANDS} value={levelDb} peak={peak.peakDb} gain={source.volume} muted={source.muted} label={`${source.name} level`} onGainChange={(gain) => updateAudio(source.id, { volume: gain, muted: false })} />
                  )}
                </div>
                {channelActions}
                <Label.xs className="mixer-strip-name" title={source.name} tone="secondary">{source.name}</Label.xs>
              </div>
            );
          }

          return (
            <div className="mixer-strip mixer-strip--horizontal" key={source.id}>
              <div className="mixer-strip-head">
                <span className="mixer-strip-icon">{sourceIcon(source.kind, source.mediaKind)}</span>
                <Label.xs className="mixer-strip-name" title={source.name} tone="secondary">{source.name}</Label.xs>
                <Label.xs className="mixer-strip-db" tone="muted">{dbLabel}</Label.xs>
                {channelActions}
              </div>
              {studioMode ? (
                <>
                  <AudioMeter size="sm" fill="banded" smoothing={80} zoneGap={1} min={METER_FLOOR_DB} max={0} zones={METER_BANDS} value={levelDb} peak={peak.peakDb} label={`${source.name} level`} />
                  <Field className="mixer-strip-fader-row mixer-fader-control" labelPlacement="hidden">
                    <Field.Label>{source.name} volume</Field.Label>
                    <Slider size="sm" min={0} max={200} value={displayedVolume} onValueChange={onVolumeChange} />
                  </Field>
                </>
              ) : (
                <div className="mixer-strip-fader-row">
                  <VolumeMeter className="flex-1" size="sm" fill="banded" smoothing={80} zoneGap={1} min={METER_FLOOR_DB} max={0} zones={METER_BANDS} value={levelDb} peak={peak.peakDb} gain={source.volume} muted={source.muted} label={`${source.name} level`} onGainChange={(gain) => updateAudio(source.id, { volume: gain, muted: false })} />
                </div>
              )}
            </div>
          );
        })}</div>}</Panel.Body>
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
      {resizer}
    </Panel>
  );
}
