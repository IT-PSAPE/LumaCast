import { brushSize, useFlux, useStore, type Brush } from '../state/store';
import { ControlSlider } from './ControlSlider';

const RANGE = brushSize.largest / brushSize.smallest;
/** Small sizes need finer steps than large ones. */
const toRadius = (value: number) => brushSize.smallest * RANGE ** (value / 100);
const toValue = (radius: number) => Math.round((Math.log(radius / brushSize.smallest) / Math.log(RANGE)) * 1000) / 10;

/** The width of the brush against the photo's long side. */
const share = (value: number) => {
  const percent = toRadius(value) * 200;
  return `${percent.toFixed(percent < 10 ? 1 : 0)}%`;
};

export interface BrushValues {
  radius: number;
  feather: number;
  strength: number;
}
const FIRST: BrushValues = { radius: 0.02, feather: 50, strength: 100 };

/** Size, edge and strength: of the next stroke, or of the repair that is open. */
export function BrushControls({
  values,
  strength,
  subject,
  disabled,
  onDraft,
  onCommit,
  onCancel,
}: {
  values: BrushValues;
  strength: string;
  subject: string;
  disabled?: boolean;
  onDraft: (change: Partial<BrushValues>) => void;
  onCommit: (change: Partial<BrushValues>) => void;
  onCancel: () => void;
}) {
  const shared = { subject, disabled, onCancel };
  return (
    <>
      <ControlSlider
        {...shared}
        label="Size"
        min={0}
        max={100}
        step={0.5}
        start={toValue(FIRST.radius)}
        value={toValue(values.radius)}
        format={share}
        parse={(percent) => toValue(Math.max(percent, 0.01) / 200)}
        onDraft={(value) => onDraft({ radius: toRadius(value) })}
        onCommit={(value) => onCommit({ radius: toRadius(value) })}
      />
      <ControlSlider
        {...shared}
        label="Feather"
        min={0}
        max={100}
        step={1}
        start={FIRST.feather}
        value={values.feather}
        onDraft={(feather) => onDraft({ feather })}
        onCommit={(feather) => onCommit({ feather })}
      />
      <ControlSlider
        {...shared}
        label={strength}
        min={0}
        max={100}
        step={1}
        start={FIRST.strength}
        value={values.strength}
        onDraft={(value) => onDraft({ strength: value })}
        onCommit={(value) => onCommit({ strength: value })}
      />
    </>
  );
}

/** The brush in hand. */
export function useBrush() {
  const store = useStore();
  const brush = useFlux((state) => state.brush);
  const set = (change: Partial<Brush>) => store.set((state) => ({ brush: { ...state.brush, ...change } }));
  return { brush, set, controls: { values: brush, subject: 'brush', onDraft: set, onCommit: set, onCancel: () => undefined } };
}
