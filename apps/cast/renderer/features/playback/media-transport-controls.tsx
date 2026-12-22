import { Pause, Play, SpeakerHigh, SpeakerX, Stop } from '@phosphor-icons/react';
import { useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { Button, Popover, Repeat, cn } from '@lumacast/ui';
import { controlOwnsShortcutKey } from '../../utils/keyboard-shortcut-target';
import { VolumeControl } from './volume-control';
import { formatPlaybackTime } from './format-playback-time';

// The player above the Videos and Audio libraries. Video and audio share one
// row, and nothing in it appears or disappears between states:
//   Play, Loop, Stop | name and time | Sync, mute, volume, Add marker, More
// Loop sits between Play and Stop, so reaching for Play never lands on Stop.
// The track (filmstrip or waveform) sits underneath.
//
// Below COMPACT_TRANSPORT_WIDTH the time moves under the track and the volume
// slider folds into the speaker button.

export const COMPACT_TRANSPORT_WIDTH = 560;

function useIsNarrow(ref: RefObject<HTMLElement | null>, below: number): boolean {
  const [narrow, setNarrow] = useState(false);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element || typeof ResizeObserver === 'undefined') return;
    // An unmeasured element (width 0) keeps the full row.
    const measure = () => { if (element.clientWidth > 0) setNarrow(element.clientWidth < below); };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [below, ref]);
  return narrow;
}

export interface MediaTransportProps {
  kind: 'Video' | 'Audio';
  /** Another operator controls the clip. */
  locked?: boolean;
  /** The picked clip's name; null while nothing is picked. */
  name: string | null;
  /** Identifies the picked clip, including when two clips share a name. */
  mediaId: string | null;
  isPlaying: boolean;
  loopEnabled: boolean;
  muted: boolean;
  volume: number;
  /** Seconds shown as the position: the scrub draft while scrubbing. */
  currentTime: number;
  duration: number;
  onTogglePlayback: () => void;
  onSeek: (seconds: number) => void;
  onToggleLoop: () => void;
  /** Takes the clip off Program, as the Program panel's Clear does. */
  onStop: () => void;
  onToggleMuted: () => void;
  onVolumeChange: (volume: number) => void;
  /** Sync button, before the sound controls. */
  sync?: ReactNode;
  /** Add marker and More, after the sound controls. */
  actions?: ReactNode;
  /** Filmstrip or waveform. */
  track: ReactNode;
  error?: string | null;
  /** Shortcut scope shared with the corresponding media bin. */
  shortcutsScope?: string;
  shortcutsEnabled?: boolean;
}

export function MediaTransport({
  kind, locked = false, name, mediaId, isPlaying, loopEnabled, muted, volume, currentTime, duration,
  onTogglePlayback, onSeek, onToggleLoop, onStop, onToggleMuted, onVolumeChange,
  sync, actions, track, error, shortcutsScope, shortcutsEnabled = true,
}: MediaTransportProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const compact = useIsNarrow(rootRef, COMPACT_TRANSPORT_WIDTH);
  const noun = kind.toLowerCase();
  const hasMedia = name !== null;
  const disabled = locked || !hasMedia;
  const position = formatPlaybackTime(hasMedia ? currentTime : 0);
  const length = formatPlaybackTime(hasMedia ? duration : 0);
  const soundIcon = muted ? <SpeakerX /> : <SpeakerHigh />;
  const muteLabel = muted ? `Unmute ${noun}` : `Mute ${noun}`;

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (!shortcutsEnabled || event.defaultPrevented || event.nativeEvent.isComposing
      || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    const target = event.target instanceof HTMLElement ? event.target : null;
    if (!target || !event.currentTarget.contains(target) || target.closest('input, textarea, select, [contenteditable="true"]')
      || controlOwnsShortcutKey(event.nativeEvent, target)) return;
    if (disabled) return;

    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      if (duration <= 0 || !Number.isFinite(currentTime)) return;
      event.preventDefault();
      event.stopPropagation();
      onSeek(Math.max(0, Math.min(duration, currentTime + (event.key === 'ArrowLeft' ? -5 : 5))));
      return;
    }
    const action = event.key === ' ' ? onTogglePlayback
      : event.key.toLowerCase() === 'l' ? onToggleLoop
      : event.key.toLowerCase() === 'u' ? onToggleMuted
      : null;
    if (!action) return;
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat) action();
  }

  return (
    // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- The focusable transport region provides its documented shortcuts.
    <div
      ref={rootRef}
      data-shortcuts-scope={shortcutsScope}
      data-shortcut-panel="transport"
      data-shortcut-id={mediaId ?? 'empty'}
      role="region"
      aria-label={`${kind} transport`}
      tabIndex={-1}
      onKeyDown={handleKeyDown}
      data-ui-region={`${noun}-transport`}
      className="mt-2 flex flex-col gap-1.5 rounded-container bg-secondary p-2"
    >
      <div className="flex min-w-0 items-center gap-3">
        <div className="flex shrink-0 items-center gap-1">
          <Button.Icon size="md" variant="primary" label={isPlaying ? 'Pause' : 'Play'} disabled={disabled} onClick={onTogglePlayback}>
            {isPlaying ? <Pause /> : <Play />}
          </Button.Icon>
          <Button.Icon size="md" pressed={loopEnabled} label={`Loop ${noun}`} disabled={locked} onClick={onToggleLoop}>
            <Repeat />
          </Button.Icon>
          <Button.Icon size="md" label={`Stop ${noun}`} title="Take it off Program" disabled={disabled} onClick={onStop}>
            <Stop />
          </Button.Icon>
        </div>
        <div className="flex min-w-0 flex-1 items-baseline gap-2 text-body-sm">
          <span className={cn('min-w-0 truncate', hasMedia ? 'text-primary' : 'text-tertiary')} title={name ?? undefined}>
            {name ?? `No ${noun}`}
          </span>
          {compact ? null : <span className="shrink-0 tabular-nums text-tertiary">{`${position} / ${length}`}</span>}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {sync}
          {compact ? (
            <Popover.Root>
              <Popover.Trigger
                render={<Button.Icon size="md" label={`${kind} sound`} title={`${Math.round(volume * 100)}%`} disabled={disabled}>{soundIcon}</Button.Icon>}
              />
              <Popover.Content placement="bottom-end" className="flex items-center gap-1 p-1.5">
                <Button.Icon size="md" label={muteLabel} disabled={disabled} onClick={onToggleMuted}>{soundIcon}</Button.Icon>
                <VolumeControl kind={kind} volume={volume} disabled={disabled} onChange={onVolumeChange} />
              </Popover.Content>
            </Popover.Root>
          ) : (
            <>
              <Button.Icon size="md" label={muteLabel} disabled={disabled} onClick={onToggleMuted}>{soundIcon}</Button.Icon>
              <VolumeControl kind={kind} volume={volume} disabled={disabled} onChange={onVolumeChange} />
            </>
          )}
          {actions}
        </div>
      </div>
      {track}
      {compact ? (
        <div className="-mt-1 flex justify-between text-caption tabular-nums text-tertiary">
          <span>{position}</span>
          <span>{length}</span>
        </div>
      ) : null}
      {error ? <div role="alert" className="text-body-sm text-error">{error}</div> : null}
    </div>
  );
}
