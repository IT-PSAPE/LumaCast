import { Slider } from '@lumacast/ui';

interface Props { kind: 'Audio' | 'Video'; volume: number; disabled: boolean; onChange: (volume: number) => void; }
export function VolumeControl({ kind, volume, disabled, onChange }: Props) {
  const percent = Math.round((volume ?? 1) * 100);
  return (
    <Slider
      value={percent}
      min={0}
      max={100}
      step={1}
      size="sm"
      disabled={disabled}
      label={`${kind} volume`}
      labelPlacement="hidden"
      valueText={`${percent}%`}
      title={`${percent}%`}
      onValueChange={(next) => onChange(next / 100)}
      className="w-16 shrink-0"
    />
  );
}
