import { Badge } from './badge';
import type { StatusTone } from './status-dot';

// The suite's tally contract: RED = on air. A source that is on the program
// output (or recording) is red; a source staged next is green "preview"; an
// unused source is quiet neutral. This is the one component allowed to bake
// that meaning in; `Badge`/`StatusDot` stay colour-only.

export type TallyState = 'live' | 'recording' | 'preview' | 'idle';

const TONE: Record<TallyState, StatusTone> = { live: 'error', recording: 'error', preview: 'success', idle: 'neutral' };
const TEXT: Record<TallyState, string> = { live: 'Live', recording: 'Rec', preview: 'Preview', idle: 'Off air' };

export interface TallyProps {
  state: TallyState;
  /** Overrides the default text (Live / Rec / Preview / Off air). */
  label?: string;
  size?: 'sm' | 'md';
  className?: string;
}

export function Tally({ state, label, size, className }: TallyProps) {
  const onAir = state === 'live' || state === 'recording';
  return (
    <Badge
      tone={TONE[state]}
      variant={onAir ? 'solid' : 'soft'}
      size={size}
      dot
      pulse={onAir}
      className={className}
    >
      {label ?? TEXT[state]}
    </Badge>
  );
}
