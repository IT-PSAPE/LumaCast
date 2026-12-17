import { memo } from 'react';
import { ContextMenu } from '@lumacast/ui';
import type { AutomationCardProps } from './automation-card-body';
import { AutomationCardBody } from './automation-card-body';

// Keep the memo wrapper together with its Impl.
function AutomationCardImpl(props: AutomationCardProps) {
  return (
    <ContextMenu.Root>
      <AutomationCardBody {...props} />
    </ContextMenu.Root>
  );
}

export const AutomationCard = memo(AutomationCardImpl);
