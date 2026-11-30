import { Badge, StatusDot, type StatusTone } from '@lumacast/ui';

export type TallyState = 'live' | 'recording' | 'preview' | 'warning' | 'idle';

const TONE: Record<TallyState, StatusTone> = {
  live: 'error', recording: 'error', preview: 'success', warning: 'warning', idle: 'neutral',
};
const TEXT: Record<TallyState, string> = {
  live: 'Live', recording: 'Rec', preview: 'Preview', warning: 'Warning', idle: 'Off air',
};

export interface TallyProps {
  state: TallyState;
  label?: string;
  size?: 'sm' | 'md';
  pulse?: boolean;
  className?: string;
}

export function Tally({ state, label, size, pulse, className }: TallyProps) {
  const onAir = state === 'live' || state === 'recording';
  const tone = TONE[state];
  return (
    <Badge tone={tone} variant={onAir ? 'solid' : 'soft'} size={size} shape="pill" className={className}>
      <StatusDot tone={onAir ? 'on-solid' : tone} pulse={pulse ?? onAir} />
      {label ?? TEXT[state]}
    </Badge>
  );
}
