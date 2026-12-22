import type { MouseEvent as ReactMouseEvent } from 'react';
import { Headphones, SpeakerHigh, SpeakerSlash } from '@phosphor-icons/react';
import { Button, Label, Tooltip, VolumeMeter, cn, type MeterTick, type MeterZone, CaretDown } from '@lumacast/ui';
import { METER_FLOOR_DB, METER_SCALE_DB, METER_ZONES, SILENT_LEVEL, linearToDb, type MeterZoneTone } from '../audio/audio-meter-model';
import { useMeterLevel, type MeterLevels } from '../audio/meter-levels';
import { channelRoute } from '../audio/channel-route';
import type { StreamSource } from '@lumacast/stream-model';

export type MixerChannelOrientation = 'horizontal' | 'vertical';

// The meters are memoised, so their zones and scale live at module scope: an inline array would be a new
// reference on every render and make every channel re-render at the 80ms capture rate.
const ZONE_TONES: Record<MeterZoneTone, 'success' | 'warning' | 'error'> = { ok: 'success', warn: 'warning', hot: 'error' };
const METER_BANDS: MeterZone[] = METER_ZONES.map((zone) => ({ from: zone.fromDb, tone: ZONE_TONES[zone.tone] }));
const METER_SCALE: Record<MixerChannelOrientation, MeterTick[]> = {
  vertical: METER_SCALE_DB.map((value) => ({ value, label: `${value}` })),
  // Numbers side by side need more room than numbers in a column.
  horizontal: METER_SCALE_DB.map((value) => ({ value, label: value % 12 === 0 ? `${value}` : undefined })),
};

export interface MixerChannelProps {
  source: StreamSource;
  /** Live level of each side after the fader, linear 0..1, by source ID. */
  levels: MeterLevels;
  orientation: MixerChannelOrientation;
  /** The source is in Program. An inactive channel keeps its controls and shows its meter in grey. */
  active: boolean;
  /** Linear gain, 0..1. The parent applies it. */
  onVolumeChange: (volume: number) => void;
  onToggleOutput: () => void;
  onToggleMonitor: () => void;
  onOpenMenu: (event: ReactMouseEvent<HTMLButtonElement>) => void;
}

function volumeLabel(volume: number): string {
  const db = linearToDb(volume);
  return db <= METER_FLOOR_DB ? '−∞ dB' : `${db.toFixed(1).replace('-', '−')} dB`;
}

/** Whether the channel is on air: a labelled band over a vertical channel, a coloured edge on a horizontal one. */
function ChannelStatus({ active, vertical }: { active: boolean; vertical: boolean }) {
  const label = active ? 'Active' : 'Inactive';
  if (!vertical) return <span role="img" aria-label={label} title={label} className={cn('w-indicator-sm shrink-0 self-stretch', active ? 'bg-success' : 'bg-tertiary')} />;
  return <Label.sm className={cn('w-full shrink-0 py-1 text-center', active ? 'bg-success-soft text-success' : 'bg-tertiary text-tertiary')}>{label}</Label.sm>;
}

/** The only part of a channel that renders at the meter rate. */
function ChannelMeter({ source, levels, inactive, orientation, onVolumeChange }: Pick<MixerChannelProps, 'source' | 'levels' | 'orientation' | 'onVolumeChange'> & { inactive: boolean }) {
  const level = useMeterLevel(levels, source.id) ?? SILENT_LEVEL;
  return (
    <VolumeMeter
      levels={{ left: linearToDb(level.left), right: linearToDb(level.right) }}
      gain={source.volume} inactive={inactive} orientation={orientation} zones={METER_BANDS} ticks={METER_SCALE[orientation]}
      zoneGap={1} smoothing peakHold label={source.name} onGainChange={onVolumeChange}
    />
  );
}

/** One audio channel of the mixer: name, volume, stereo meter with its handle, and where it goes. */
export function MixerChannel({ source, levels, orientation, active, onVolumeChange, onToggleOutput, onToggleMonitor, onOpenMenu }: MixerChannelProps) {
  const vertical = orientation === 'vertical';
  const route = channelRoute(source);

  const name = (
    <Button variant="ghost" size="sm" className="min-w-0 max-w-full gap-1 px-1" aria-haspopup="menu" aria-label={`${source.name} options`} title={source.name} onClick={onOpenMenu}>
      <span className="truncate">{source.name}</span>
      <CaretDown className="size-icon-sm shrink-0" aria-hidden="true" />
    </Button>
  );
  const volume = <Label.sm className="shrink-0 tabular-nums" tone="muted">{volumeLabel(source.volume)}</Label.sm>;
  const meter = <ChannelMeter source={source} levels={levels} inactive={!active || !route.output} orientation={orientation} onVolumeChange={onVolumeChange} />;
  const routes = (
    <div role="group" aria-label={`${source.name} routing`} className="flex shrink-0 items-center gap-0.5">
      <Tooltip content={route.output ? 'Mute output' : 'Unmute output'}>
        <Button.Icon variant="ghost" size="md" aria-pressed={route.output} label={`${source.name} output`} className={cn(!route.output && 'text-error')} onClick={onToggleOutput}>
          {route.output ? <SpeakerHigh /> : <SpeakerSlash />}
        </Button.Icon>
      </Tooltip>
      <Tooltip content={route.monitor ? 'Stop monitoring' : 'Monitor'}>
        <Button.Icon variant="ghost" size="md" pressed={route.monitor} label={`${source.name} monitor`} onClick={onToggleMonitor}>
          <Headphones />
        </Button.Icon>
      </Tooltip>
    </div>
  );

  if (vertical) {
    return (
      <div data-orientation="vertical" className="flex h-full min-h-0 w-24 shrink-0 flex-col border-r border-secondary">
        <ChannelStatus active={active} vertical />
        <div className="flex w-full flex-col items-center gap-1 px-1 pt-1">
          {name}
          {volume}
        </div>
        <div className="flex min-h-24 flex-1 justify-center px-2 py-3">{meter}</div>
        <div className="flex justify-center pb-1.5">{routes}</div>
      </div>
    );
  }

  return (
    <div data-orientation="horizontal" className="flex w-full shrink-0 border-b border-secondary">
      <ChannelStatus active={active} vertical={false} />
      <div className="flex min-w-0 flex-1 flex-col gap-1 px-2 py-1.5">
        <div className="flex min-w-0 items-center justify-between gap-2">
          <span className="-ml-1 flex min-w-0">{name}</span>
          {volume}
        </div>
        <div className="flex min-w-0 items-start gap-2">
          <div className="min-w-0 flex-1 pl-1">{meter}</div>
          {routes}
        </div>
      </div>
    </div>
  );
}
