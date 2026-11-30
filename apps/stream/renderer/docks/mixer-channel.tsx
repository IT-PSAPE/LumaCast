import type { MouseEvent as ReactMouseEvent } from 'react';
import { SlidersHorizontal, SpeakerHigh, SpeakerSlash } from '@phosphor-icons/react';
import { AudioMeter, Button, Field, Label, Slider, Tooltip, VolumeMeter, cn, type MeterZone } from '@lumacast/ui';
import { sourceIcon } from '../source/source-ui';
import { METER_FLOOR_DB, METER_ZONES, linearToDb, type MeterZoneTone } from '../audio/audio-meter-model';
import type { StreamSource } from '../../shared/desktop-api';

// `AudioMeter` is memoised, so the zones live at module scope: an inline array would be a new reference
// on every render and make every channel re-render at the 80ms capture rate.
const ZONE_TONES: Record<MeterZoneTone, 'success' | 'warning' | 'error'> = { ok: 'success', warn: 'warning', hot: 'error' };
const METER_BANDS: MeterZone[] = METER_ZONES.map((zone) => ({ from: zone.fromDb, tone: ZONE_TONES[zone.tone] }));

export type MixerChannelOrientation = 'horizontal' | 'vertical';
/** `separate`: a Slider beside the meter. `on-meter`: the gain handle is integrated into the meter. */
export type MixerChannelFader = 'separate' | 'on-meter';

export interface MixerChannelProps {
  source: StreamSource;
  /** Live pre-fader level, linear 0..1. */
  level: number;
  orientation: MixerChannelOrientation;
  fader: MixerChannelFader;
  /** Linear gain, 0..2. The parent applies it and unmutes the channel. */
  onVolumeChange: (volume: number) => void;
  onToggleMute: () => void;
  onOpenMenu: (event: ReactMouseEvent<HTMLButtonElement>) => void;
}

// Elevated card: the same surface tokens as Tile (secondary fill, primary border, strong border on hover).
const cardStyles = 'flex min-w-0 flex-col gap-1 rounded-container border border-primary bg-secondary p-1.5 transition-colors hover:border-strong motion-reduce:transition-none';

/** One audio channel of the mixer: orientation x fader (Figma Mixer channel). */
export function MixerChannel({ source, level, orientation, fader, onVolumeChange, onToggleMute, onOpenMenu }: MixerChannelProps) {
  const vertical = orientation === 'vertical';
  const levelDb = linearToDb(level);
  const displayedVolume = source.muted ? 0 : Math.round(source.volume * 100);
  const dbLabel = source.muted ? 'Muted' : `${Math.round(linearToDb(source.volume) * 10) / 10} dB`;
  const levelLabel = `${source.name} level`;
  const meterProps = { size: 'sm', fill: 'banded', smoothing: true, zoneGap: 1, min: METER_FLOOR_DB, max: 0, zones: METER_BANDS, value: levelDb, peakHold: true } as const;

  const controls = (
    <div className={cn('flex shrink-0 items-center gap-1', vertical && 'justify-center')}>
      <Tooltip content={source.muted ? 'Unmute' : 'Mute'}><Button.Icon variant="ghost" size="xs" pressed={source.muted} label={`Mute ${source.name}`} onClick={onToggleMute}>
        {source.muted ? <SpeakerSlash /> : <SpeakerHigh />}
      </Button.Icon></Tooltip>
      <Button.Icon variant="ghost" size="xs" label={`${source.name} options`} onClick={onOpenMenu}><SlidersHorizontal /></Button.Icon>
    </div>
  );

  const slider = (
    <Field className={vertical ? 'h-full w-icon-md min-h-0 [&>div]:h-full' : '[&>div]:min-w-0 [&>div]:flex-1'} labelPlacement="hidden">
      <Field.Label>{source.name} volume</Field.Label>
      <Slider orientation={vertical ? 'vertical' : 'horizontal'} size="sm" min={0} max={200} value={displayedVolume} onValueChange={(value) => onVolumeChange(value / 100)} />
    </Field>
  );

  const visual = fader === 'separate'
    ? vertical
      ? <><AudioMeter {...meterProps} orientation="vertical" label={levelLabel} />{slider}</>
      : <><AudioMeter {...meterProps} label={levelLabel} />{slider}</>
    : <VolumeMeter {...meterProps} className={vertical ? undefined : 'flex-1'} orientation={orientation} gain={source.volume} muted={source.muted} label={levelLabel} onGainChange={onVolumeChange} />;

  if (vertical) {
    return (
      <div data-orientation="vertical" data-fader={fader} className={cn(cardStyles, 'h-full min-h-0 w-16 shrink-0 items-center')}>
        <Label.xs className="w-full text-center" tone="muted">{dbLabel}</Label.xs>
        <div className="flex min-h-0 w-full flex-1 items-stretch justify-center gap-1">{visual}</div>
        {controls}
        <Label.xs className="w-full text-center" title={source.name} tone="secondary">{source.name}</Label.xs>
      </div>
    );
  }

  return (
    <div data-orientation="horizontal" data-fader={fader} className={cn(cardStyles, 'min-h-17 w-full')}>
      <div className="flex w-full min-w-0 items-center gap-1">
        <span className="grid shrink-0 text-tertiary">{sourceIcon(source.kind, source.mediaKind)}</span>
        <Label.xs className="flex-1" title={source.name} tone="secondary">{source.name}</Label.xs>
        <Label.xs className="ml-auto shrink-0" tone="muted">{dbLabel}</Label.xs>
        {controls}
      </div>
      {fader === 'separate' ? visual : <div className="flex w-full min-w-0 items-center gap-1">{visual}</div>}
    </div>
  );
}
