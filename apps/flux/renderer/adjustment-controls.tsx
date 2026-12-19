import { adjustmentControls, type AdjustmentKey } from "@lumacast/photo-model";
import { Button, Slider, Field } from "@lumacast/ui";
import type { RecipeControls } from "./adjustment-types";

export function formatted(key: AdjustmentKey, value: number): string {
  return `${value > 0 ? "+" : ""}${key === "exposure" ? value.toFixed(2) : value}`;
}

export function AdjustmentControls({
  group,
  controls,
}: {
  group: (typeof adjustmentControls)[number][5];
  controls: RecipeControls;
}) {
  const { recipe, disabled, readOnly, interactionKey, onCancel, onChange, onCommitValue, onCommit } = controls;
  return adjustmentControls
    .filter((control) => control[5] === group)
    .map(([key, label, min, max, step]) => (
      <div key={key} className="adjustment my-1">
        <div className="flex items-center justify-between text-secondary text-label-sm">
          <span>{label}</span>
          <Button
            size="sm"
            variant="ghost"
            className="min-w-10 justify-end tabular-nums"
            title={`Reset ${label}`}
            aria-label={`Reset ${label}`}
            onClick={() => onCommit({ [key]: 0 })}
            disabled={disabled || readOnly}
          >
            {formatted(key, recipe?.[key] ?? 0)}
          </Button>
        </div>
        <Field labelPlacement="hidden">
          <Field.Label>{label}</Field.Label>
          <Slider
            size="sm"
            valueText={formatted(key, recipe?.[key] ?? 0)}
            disabled={disabled}
            readOnly={readOnly}
            interactionKey={interactionKey}
            onCancel={onCancel}
            min={min}
            max={max}
            step={step}
            value={recipe?.[key] ?? 0}
            onValueChange={(value) => onChange(key, value)}
            onCommit={(value) => onCommitValue(key, value)}
          />
        </Field>
      </div>
    ));
}
