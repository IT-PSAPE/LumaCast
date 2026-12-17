import { useConfirm } from '@lumacast/ui';
import type { Macro } from '@lumacast/automation';

/** Asks before a macro goes for good. The macro list and the property panel ask the same question. */
export function useConfirmDeleteMacro() {
  const confirm = useConfirm();
  return (macro: Macro) => confirm({
    title: `Delete "${macro.name}"?`,
    description: 'This macro will be permanently removed. Existing slide bindings to it are also removed.',
    confirmLabel: 'Delete',
    tone: 'danger',
  });
}
