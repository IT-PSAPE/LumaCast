import { Badge } from './badge';
import type { StatusTone } from './status-dot';

// The suite's tally contract: RED = on air. A source that is on the program
// output (or recording) is red; a source staged next is green "preview"; an
// unused source is quiet neutral; an amber `warning` marks a degraded-but-not-
// failed state (reconnecting, frames dropped). This is the one component allowed to bake
// that meaning in; `Badge`/`StatusDot` stay colour-only.

export type TallyState = 'live' | 'recording' | 'preview' | 'warning' | 'idle';

const TONE: Record<TallyState, StatusTone> = { live: 'error', recording: 'error', preview: 'success', warning: 'warning', idle: 'neutral' };
const TEXT: Record<TallyState, string> = { live: 'Live', recording: 'Rec', preview: 'Preview', warning: 'Warning', idle: 'Off air' };

export interface TallyProps {
  state: TallyState;
  /** Overrides the default text (Live / Rec / Preview / Warning / Off air). */
  label?: string;
  size?: 'sm' | 'md';
  /** Pulse the dot. Defaults on for live/recording; set it to draw attention to a `warning` (e.g. reconnecting). */
  pulse?: boolean;
  className?: string;
}

export function Tally({ state, label, size, pulse, className }: TallyProps) {
  const onAir = state === 'live' || state === 'recording';
  return (
    <Badge
      tone={TONE[state]}
      variant={onAir ? 'solid' : 'soft'}
      size={size}
      dot
      pulse={pulse ?? onAir}
      className={className}
    >
      {label ?? TEXT[state]}
    </Badge>
  );
}
