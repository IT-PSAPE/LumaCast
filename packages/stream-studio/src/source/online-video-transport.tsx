import { useState } from 'react';
import { Pause, Play, Square } from '@phosphor-icons/react';
import { ArrowCounterClockwise, Field, Slider, Toolbar } from '@lumacast/ui';
import type { OnlineVideoCommand } from '@lumacast/stream-model';
import { stopToolbarRovingForIndependentControl } from '../shared/toolbar-keyboard';
import { formatMediaTime, MediaTransport } from './media-transport';
import { useOnlineVideoState } from './online-video-playback';

/** Playback buttons and position of an online video. A live stream has no position to go to. */
export function OnlineVideoTransport({ runtimeId, shortcutId, name, scopeName, locked, onControl }: {
  runtimeId: string;
  shortcutId: string;
  name: string;
  scopeName: string;
  /** Somebody else controls Program, where the video is showing. */
  locked: boolean;
  onControl: (runtimeId: string, command: OnlineVideoCommand | { type: 'toggle' }) => void;
}) {
  const state = useOnlineVideoState(runtimeId);
  // Pages seek too slowly to follow a drag, so only where it ends is sent.
  const [dragged, setDragged] = useState<number | null>(null);
  const disabled = locked || state === null;
  const live = state?.duration === Infinity;
  const duration = state?.duration ?? 0;
  const currentTime = dragged ?? state?.currentTime ?? 0;
  const run = (command: OnlineVideoCommand | { type: 'toggle' }) => { if (!disabled) onControl(runtimeId, command); };
  return <MediaTransport shortcutId={shortcutId} label="Online video playback" title={`${name} · ${scopeName}`} onToggle={() => run({ type: 'toggle' })}>
    <Toolbar.Button icon variant="ghost" size="md" label={state?.ended ? 'Replay video' : state?.paused === false ? 'Pause video' : 'Play video'}
      disabled={disabled} onClick={() => run({ type: 'toggle' })}>
      {state?.paused === false ? <Pause /> : <Play />}
    </Toolbar.Button>
    {!live && <Toolbar.Button icon variant="ghost" size="md" label="Restart video" disabled={disabled}
      onClick={() => run({ type: 'restart' })}><ArrowCounterClockwise /></Toolbar.Button>}
    <Toolbar.Button icon variant="ghost" size="md" label="Stop video" disabled={disabled}
      onClick={() => run({ type: 'stop' })}><Square /></Toolbar.Button>
    {!live && <div role="presentation" className="w-24" onKeyDown={stopToolbarRovingForIndependentControl}>
      <Field labelPlacement="hidden" disabled={disabled || duration <= 0}>
        <Field.Label>Video position</Field.Label>
        <Slider size="sm" className="w-full" min={0} max={duration > 0 ? duration : 100} step={0.1} value={Math.min(currentTime, duration)}
          valueText={formatMediaTime(currentTime)} disabled={disabled || duration <= 0} onValueChange={setDragged}
          onCommit={(time) => { setDragged(null); run({ type: 'seek', time }); }} onCancel={() => setDragged(null)} />
      </Field>
    </div>}
    <span className="shrink-0 text-body-sm tabular-nums text-secondary" role="timer" data-testid="stage-media-time"
      aria-label={live ? 'Live stream' : `Video ${formatMediaTime(currentTime)} of ${formatMediaTime(duration)}`}>
      {live ? 'LIVE' : `${formatMediaTime(currentTime)} / ${formatMediaTime(duration)}`}
    </span>
  </MediaTransport>;
}
