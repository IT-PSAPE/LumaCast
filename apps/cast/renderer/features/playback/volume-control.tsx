import { Field, Slider } from '@lumacast/ui';

interface Props { kind: 'Audio' | 'Video'; volume: number; disabled: boolean; onChange: (volume: number) => void; }
export function VolumeControl({ kind, volume, disabled, onChange }: Props) {
  const percent = Math.round((volume ?? 1) * 100);
  return (
    <Field labelPlacement="hidden">
      <Field.Label>{`${kind} volume`}</Field.Label>
      <Slider
        value={percent}
        min={0}
        max={100}
        step={1}
        size="sm"
        disabled={disabled}
        valueText={`${percent}%`}
        onValueChange={(next) => onChange(next / 100)}
        className="w-32 shrink-0"
      >
        <Slider.Value>{`${percent}%`}</Slider.Value>
      </Slider>
    </Field>
  );
}
