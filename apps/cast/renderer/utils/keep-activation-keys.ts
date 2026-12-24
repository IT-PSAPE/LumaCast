import type { KeyboardEvent } from 'react';

/** Lets a focused toolbar button handle its activation keys before the global Take shortcut. */
export function keepActivationKeys(event: KeyboardEvent): void {
  if ((event.key === 'Enter' || event.key === ' ') && !(event.altKey || event.ctrlKey || event.metaKey || event.shiftKey)) event.stopPropagation();
}
