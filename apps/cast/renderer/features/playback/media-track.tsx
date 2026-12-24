import { useMemo, useState } from 'react';
import { cn, Popover, Slider, Field } from '@lumacast/ui';
import { MarkerRow, type MediaSyncController } from './media-sync-editor';
import { useVideoFilmstrip } from './use-video-filmstrip';
import { useAudioWaveform } from './use-audio-waveform';
import { formatPlaybackTime } from './format-playback-time';

interface Props {
  kind: 'Audio' | 'Video';
  src?: string;
  duration: number;
  currentTime: number;
  disabled: boolean;
  /** Another operator controls the clip: markers still open, and nothing seeks. */
  locked?: boolean;
  controller: MediaSyncController;
  onSeek: (seconds: number) => void;
  onScrubStart: () => void;
  onScrubEnd: () => void;
}

export function MediaTrack({ kind, src, duration, currentTime, disabled, locked = false, controller, onSeek, onScrubStart, onScrubEnd }: Props) {
  const [selection, setSelection] = useState<{ id: string; anchor: HTMLElement } | null>(null);
  const marker = controller.markers.find((entry) => entry.id === selection?.id);
  const progress = duration > 0 ? Math.max(0, Math.min(100, currentTime / duration * 100)) : 0;
  return (
    <div className="relative">
      <div className={cn('relative h-16 overflow-hidden border border-secondary', kind === 'Audio' && 'bg-brand-soft')} data-ui-region={kind === 'Audio' ? 'audio-waveform' : 'video-filmstrip'}>
        {kind === 'Audio' ? <Waveform src={src} progress={progress} /> : <Filmstrip src={src} progress={progress} />}
        {/* Invisible overlay Slider: slider semantics (role, name, arrows/Home/End/Page keys)
            with click-anywhere-to-seek over the content; a faint wash marks keyboard focus. */}
        <Field labelPlacement="hidden">
          <Field.Label>{kind} scrubber</Field.Label>
          <Slider
            overlay
            value={Math.min(currentTime, duration)}
            min={0}
            max={duration > 0 ? duration : 0.01}
            step={0.01}
            disabled={locked || disabled || duration <= 0}
            onValueChange={onSeek}
            onScrubStart={onScrubStart}
            onScrubEnd={onScrubEnd}
          />
        </Field>
        <div aria-hidden="true" className="pointer-events-none absolute inset-y-0 w-px bg-white" style={{ left: `${progress}%` }} />
        {duration > 0 ? controller.markers.map((entry, index) => {
          const slideIndex = controller.boundSlides.findIndex((slide) => slide.id === entry.slideId);
          const label = `Marker ${index + 1}, ${formatPlaybackTime(entry.timeMs / 1000)}, ${slideIndex >= 0 ? `Slide ${slideIndex + 1}` : 'Unassigned'}`;
          return <button key={entry.id} type="button" aria-label={label} title={label} aria-expanded={selection?.id === entry.id}
            onClick={(event) => { if (!locked) controller.seekToMarker(entry.timeMs); setSelection({ id: entry.id, anchor: event.currentTarget }); }}
            className="absolute top-0 h-full w-5 border-l border-brand-solid text-left"
            style={{ left: `clamp(0px, ${Math.min(100, entry.timeMs / 1000 / duration * 100)}%, calc(100% - 20px))` }}>
            <span className="absolute left-0 top-0 rounded-br-hairline bg-brand-solid px-1 text-caption text-on-solid">{slideIndex >= 0 ? slideIndex + 1 : '•'}</span>
          </button>;
        }) : null}
      </div>
      <Popover.Root anchor={selection?.anchor ?? null} open={Boolean(marker)} onOpenChange={(nextOpen) => { if (!nextOpen) setSelection(null); }}>
        <Popover.Content placement="top" className="w-80 max-w-none p-2">
          {marker ? <div data-shortcuts-scope="ignore"><MarkerRow marker={marker} index={controller.markers.indexOf(marker)} controller={controller} disabled={locked && controller.enabled} /></div> : null}
        </Popover.Content>
      </Popover.Root>
    </div>
  );
}

type PreviewProps = { src?: string; progress: number };

function Waveform({ src, progress }: PreviewProps) {
  const waveform = useAudioWaveform(src);
  const path = useMemo(() => waveform.peaks.map((peak, index) => {
    const x = (index + 0.5) * 1200 / waveform.peaks.length;
    const height = Math.max(0.6, peak * 17);
    return `M${x.toFixed(1)},${(29 - height).toFixed(1)}V${(29 + height).toFixed(1)}`;
  }).join(' '), [waveform.peaks]);
  return (
    <>
      <div className="pointer-events-none absolute inset-y-0 left-0 bg-brand-subtle" style={{ width: `${progress}%` }} />
      <svg aria-hidden="true" viewBox="0 0 1200 58" preserveAspectRatio="none" className="pointer-events-none absolute inset-0 h-full w-full" style={{ color: 'var(--color-brand)' }}>
        {path ? <path d={path} stroke="currentColor" strokeWidth="1.5" /> : <path d="M0 29H1200" stroke="currentColor" strokeOpacity="0.3" />}
      </svg>
      {waveform.status !== 'ready' && src ? <span className="pointer-events-none absolute bottom-1 left-2 text-caption text-tertiary">{waveform.status === 'loading' ? 'Loading waveform…' : 'Waveform unavailable'}</span> : null}
    </>
  );
}

function Filmstrip({ src, progress }: PreviewProps) {
  const filmstrip = useVideoFilmstrip(src);
  return (
    <>
      <div aria-hidden="true" className="absolute inset-0 flex">
        {Array.from({ length: 12 }, (_, index) => {
          const frame = filmstrip.frames[index];
          return frame
            ? (
              <img
                key={`${src ?? 'video'}:${index}`}
                src={frame}
                alt=""
                className="h-full min-w-0 flex-1 bg-black object-contain"
                draggable={false}
              />
            )
            : <div key={index} className={index % 2 === 0 ? 'min-w-0 flex-1 bg-tertiary' : 'min-w-0 flex-1 bg-secondary'} />;
        })}
      </div>
      <div className="pointer-events-none absolute inset-y-0 left-0 bg-brand-soft" style={{ width: `${progress}%` }} />
      {src && filmstrip.status !== 'ready' ? (
        <span className="pointer-events-none absolute bottom-1 left-2 rounded-control bg-surface-floating px-1 text-caption text-tertiary">
          {filmstrip.status === 'loading' ? 'Loading preview…' : 'Preview unavailable'}
        </span>
      ) : null}
    </>
  );
}
