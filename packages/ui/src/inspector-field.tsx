import type { ReactNode } from 'react';
import { Field } from './field';

/** A labelled row of a property panel. Labels share one column, so every control in the panel starts at the same place. */
export function InspectorField({ label, disabled, children }: { label: string; disabled?: boolean; children: ReactNode }) {
  return (
    <Field labelPlacement="inline" size="sm" disabled={disabled} className="min-h-control-md flex-nowrap [&>:nth-child(2)]:min-w-0 [&>:nth-child(2)]:flex-1">
      <Field.Label className="w-20">{label}</Field.Label>
      {children}
    </Field>
  );
}

/** The name of a value inside its box, for boxes that share a row and have no room for a label beside them. */
export function FieldPrefix({ children }: { children: ReactNode }) {
  return <span aria-hidden="true" className="pointer-events-none order-first flex shrink-0 select-none items-center text-tertiary">{children}</span>;
}

/** The unit of a value, inside its box. */
export function FieldSuffix({ children }: { children: ReactNode }) {
  return <span aria-hidden="true" className="pointer-events-none shrink-0 select-none text-tertiary">{children}</span>;
}
