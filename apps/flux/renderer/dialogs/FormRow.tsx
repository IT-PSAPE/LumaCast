import { Label } from '@lumacast/ui';
import type { ReactNode } from 'react';

/** A line in a dialog: what it is, and the control beside it. The control names itself. */
export function FormRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-h-7 items-center gap-3">
      <Label.md tone="secondary" className="w-20 shrink-0" aria-hidden="true">
        {label}
      </Label.md>
      <div className="flex min-w-0 flex-1 items-center gap-2">{children}</div>
    </div>
  );
}
