import { useEffect, useState } from 'react';
import { FloppyDisk } from '@phosphor-icons/react';
import { Button, Label } from '@lumacast/ui';
import type { RemoteStudioChannel, RemoteStudioCommand } from '@lumacast/stream-model';
import { CHANNEL_ICONS, ChannelRunActions, type ChannelState } from '../features/channels';
import { formatElapsed } from '../shared/format-elapsed';

const RUN_STATES: Record<RemoteStudioChannel['state'], ChannelState> = { off: 'ready', starting: 'connecting', on: 'live', paused: 'paused', error: 'failed' };

function useHostNow(running: boolean, clockOffsetMs: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [running]);
  return now + clockOffsetMs;
}

function detail({ state, message, startedAtMs, canStart }: RemoteStudioChannel, now: number): string | null {
  if (message) return message;
  if (state === 'on') return startedAtMs === null ? 'On' : formatElapsed(now - startedAtMs, 'full');
  if (state === 'starting') return 'Starting';
  if (state === 'paused') return 'Paused';
  if (state === 'error') return 'Failed';
  return canStart ? null : 'Set up on the host';
}

/** The host's outputs. They are chosen and set up there; here each can be started and stopped. */
export function RemoteChannels({ channels, locked, clockOffsetMs, onCommand }: {
  channels: readonly RemoteStudioChannel[];
  locked: boolean;
  clockOffsetMs: number;
  onCommand: (command: RemoteStudioCommand) => void;
}) {
  const now = useHostNow(channels.some(({ startedAtMs }) => startedAtMs !== null), clockOffsetMs);
  return (
    <ul className="flex flex-col gap-4 p-3" aria-label="Channels">
      {channels.map((channel) => {
        const text = detail(channel, now);
        return (
          <li key={channel.id} className="flex min-w-0 items-center gap-3">
            <span aria-hidden="true" className="shrink-0 text-secondary [&>svg]:size-icon-md">{CHANNEL_ICONS[channel.id]}</span>
            <span className="flex min-w-0 flex-1 flex-col">
              <Label.sm tone="primary">{channel.name}</Label.sm>
              {text && <span className={`break-words text-label-sm tabular-nums ${channel.state === 'error' ? 'text-error' : 'text-tertiary'}`}
                role={channel.state === 'error' ? 'alert' : undefined}>{text}</span>}
            </span>
            {/* A disabled fieldset also covers Stop, which the shared buttons never disable themselves. */}
            <fieldset disabled={locked} className="flex shrink-0 items-center gap-1">
              {channel.id === 'replay' && channel.state === 'on' && (
                <Button.Icon size="lg" label="Save replay" disabled={locked || channel.canSave === false} onClick={() => onCommand({ type: 'saveReplay' })}><FloppyDisk /></Button.Icon>
              )}
              <ChannelRunActions name={channel.name} state={RUN_STATES[channel.state]} canStart={channel.canStart && !locked}
                onStart={() => onCommand({ type: 'startChannel', channelId: channel.id })}
                onStop={() => { if (!locked) onCommand({ type: 'stopChannel', channelId: channel.id }); }} />
            </fieldset>
          </li>
        );
      })}
    </ul>
  );
}
