import { useEffect, useRef, useState } from 'react';
import { NumberField, Select } from '@lumacast/ui';
import { unitMs, waitUnit, type WaitUnit } from './step-text';

interface WaitFieldsProps {
  durationMs: number;
  onChange: (ms: number) => void;
  autoFocus?: boolean;
}

const toAmount = (ms: number, unit: WaitUnit): number => Number((ms / unitMs(unit)).toFixed(3));
const toMs = (amount: number, unit: WaitUnit): number => Math.round(Number(amount.toFixed(3)) * unitMs(unit));

/** How long a wait lasts, as a number and a unit. Used in the property panel and in the popover on the canvas. */
export function WaitFields({ durationMs, onChange, autoFocus }: WaitFieldsProps) {
  const [unit, setUnit] = useState(() => waitUnit(durationMs));
  // The last length this component asked for. Anything else is a change from outside, which picks its own unit.
  const [known, setKnown] = useState(durationMs);
  if (durationMs !== known) {
    setKnown(durationMs);
    setUnit(waitUnit(durationMs));
  }

  const amountRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!autoFocus) return;
    amountRef.current?.focus();
    amountRef.current?.select();
  }, [autoFocus]);

  function commit(ms: number) {
    setKnown(ms);
    onChange(ms);
  }

  return (
    <div className="flex min-w-0 items-center gap-2">
      <NumberField
        aria-label="Duration"
        commitOn="change"
        min={0}
        value={toAmount(durationMs, unit)}
        onValueChange={(amount) => commit(toMs(amount, unit))}
        className="min-w-0 flex-1"
        ref={amountRef}
      />
      <Select
        aria-label="Unit"
        value={unit}
        onValueChange={(next) => { setUnit(next); commit(toMs(toAmount(durationMs, unit), next)); }}
        className="w-auto shrink-0"
      >
        <Select.Option value="seconds">seconds</Select.Option>
        <Select.Option value="minutes">minutes</Select.Option>
      </Select>
    </div>
  );
}
