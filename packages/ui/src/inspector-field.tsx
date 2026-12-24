import type { ReactNode } from 'react';
import { Field } from './field';

/** A labelled control of a property panel. The label sits over the control, which takes the panel's full width. */
export function InspectorField({ label, disabled, children }: { label: string; disabled?: boolean; children: ReactNode }) {
  return (
    <Field size="xs" disabled={disabled} className="gap-0.5">
      <Field.Label>{label}</Field.Label>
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
