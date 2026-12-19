import { useConfirm } from '@lumacast/ui';
import type { Automation } from '@lumacast/automation';

/** Asks before an automation goes for good. The automation list and the property panel ask the same question. */
export function useConfirmDeleteAutomation() {
  const confirm = useConfirm();
  return (automation: Automation) => confirm({
    title: `Delete "${automation.name}"?`,
    description: 'This automation will be permanently removed, along with the triggers that start it.',
    confirmLabel: 'Delete',
    tone: 'danger',
  });
}
