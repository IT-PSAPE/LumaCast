import { ContextMenu } from '@lumacast/ui';
import type { MouseEvent as ReactMouseEvent } from 'react';
import type { Id } from '@lumacast/kernel';
import type { useMultiSelection } from '@lumacast/selection';
import type { Automation } from '@lumacast/automation';
import { AutomationListItemBody } from './automation-list-item-body';

interface AutomationListItemProps {
  automation: Automation;
  isActive: boolean;
  selection: ReturnType<typeof useMultiSelection>;
  onSelect: (event: ReactMouseEvent<HTMLElement>) => void;
  onContextMenu: (event: ReactMouseEvent<HTMLElement>) => void;
  onDuplicate: () => void;
  onDelete: () => void;
  onDuplicateMany: (ids: Id[]) => void;
  onDeleteMany: (ids: Id[]) => void;
}

export function AutomationListItem(props: AutomationListItemProps) {
  return (
    <ContextMenu.Root>
      <AutomationListItemBody {...props} />
    </ContextMenu.Root>
  );
}
