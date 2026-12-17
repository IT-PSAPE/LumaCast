import { Play, Stop } from '@phosphor-icons/react';
import { Button } from '@lumacast/ui';
import type { ChannelState } from './channel-card';

export interface ChannelRunActionsProps {
  /** The channel's name, used in the button labels. */
  name: string;
  state: ChannelState;
  /** Whether Play can start the output now. */
  canStart: boolean;
  onStart(): void;
  onStop(): void;
  /** A first connect is cancelled, an established stream is stopped. */
  cancelsConnect?: boolean;
}

/** Play while the output is idle or failed, Stop while it runs. The two never show together. */
export function ChannelRunActions({ name, state, canStart, onStart, onStop, cancelsConnect = false }: ChannelRunActionsProps) {
  if (state === 'connecting' || state === 'live' || state === 'paused') {
    return (
      <Button.Icon variant="danger" size="md" label={`${state === 'connecting' && cancelsConnect ? 'Cancel' : 'Stop'} ${name}`} onClick={onStop}>
        <Stop weight="fill" />
      </Button.Icon>
    );
  }
  return (
    <Button.Icon variant="success" size="md" label={`Start ${name}`} disabled={!canStart} onClick={onStart}>
      <Play weight="fill" />
    </Button.Icon>
  );
}
