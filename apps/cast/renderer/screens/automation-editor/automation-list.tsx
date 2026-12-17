import { useCallback } from 'react';
import type { MouseEvent as ReactMouseEvent } from 'react';
import type { Id } from '@lumacast/kernel';
import { SortableList, useSortableOrder, type SortableOrderCommit } from '@renderer/components/layout/sortable-list';
import { commitSelectedReorder, runSelectionActions } from '@lumacast/selection';
import type { Automation } from '@lumacast/automation';
import { useConfirm } from '@lumacast/ui';
import { useAutomation } from '../../features/automation';
import { useMultiSelection, useMultiSelectionKeyHandler, type SelectionModifiers } from '@lumacast/selection';
import { AutomationListItem } from './automation-list-item';

const automationId = (automation: Automation) => automation.id;

interface AutomationListProps {
  automations: Automation[];
  currentAutomationId: Automation['id'] | null;
  onSelect: (id: Automation['id']) => void;
  onDuplicate: (id: Automation['id']) => void;
  onDelete: (automation: Automation) => void;
}

export function AutomationList({ automations, currentAutomationId, onSelect, onDuplicate, onDelete }: AutomationListProps) {
  const confirm = useConfirm();
  const { actions: { reorderAutomation, duplicateAutomation, deleteAutomation } } = useAutomation();
  const selection = useMultiSelection(automations.map(automationId), 'automation-editor');
  const selectItem = selection.select;
  const handleSelectionKeys = useMultiSelectionKeyHandler({
    selectedCount: selection.selectedIds.size,
    selectAll: selection.selectAll,
    clearSelection: selection.clearSelection,
  });

  const commitReorder = useCallback(
    // Unguarded: a rejection is what reverts the optimistic order.
    (change: SortableOrderCommit) => commitSelectedReorder(change, reorderAutomation),
    [reorderAutomation],
  );

  const { items: orderedAutomations, dnd } = useSortableOrder({
    items: automations,
    getId: automationId,
    commit: commitReorder,
    selectedIds: selection.selectedIds,
  });

  const handleSelect = useCallback((id: Id, event: ReactMouseEvent<HTMLElement>) => {
    const modifiers: SelectionModifiers = {
      shiftKey: event.shiftKey,
      metaKey: event.metaKey,
      ctrlKey: event.ctrlKey,
    };
    selectItem(id, modifiers);
    if (!modifiers.shiftKey && !modifiers.metaKey && !modifiers.ctrlKey) onSelect(id);
  }, [onSelect, selectItem]);

  const handleContextMenu = useCallback((id: Id, event: ReactMouseEvent<HTMLElement>) => {
    const modifiers: SelectionModifiers = {
      shiftKey: event.shiftKey,
      metaKey: event.metaKey,
      ctrlKey: event.ctrlKey,
    };
    if (modifiers.shiftKey || modifiers.metaKey || modifiers.ctrlKey) {
      selectItem(id, modifiers);
    } else if (!selection.selectedIds.has(id)) {
      selectItem(id);
      onSelect(id);
    }
  }, [onSelect, selectItem, selection.selectedIds]);

  const handleDuplicateMany = useCallback(async (ids: Id[]) => {
    await runSelectionActions(ids, duplicateAutomation);
  }, [duplicateAutomation]);

  const handleDeleteMany = useCallback(async (ids: Id[]) => {
    const ok = await confirm({
      title: `Delete ${ids.length} automations?`,
      description: 'These automations will be permanently removed, along with the triggers that start them.',
      confirmLabel: 'Delete',
      tone: 'danger',
    });
    if (!ok) return;
    await runSelectionActions(ids, deleteAutomation);
  }, [confirm, deleteAutomation]);

  return (
    <SortableList.Root {...dnd}>
      <div className="grid min-w-0 grid-cols-1 content-start gap-1" role="grid" tabIndex={-1} aria-label="Automations" data-shortcuts-scope="ignore" onKeyDown={handleSelectionKeys}>
        {orderedAutomations.map((automation) => (
          <AutomationListItem
            key={automation.id}
            automation={automation}
            isActive={currentAutomationId === automation.id}
            selection={selection}
            onSelect={(event) => handleSelect(automation.id, event)}
            onContextMenu={(event) => handleContextMenu(automation.id, event)}
            onDuplicate={() => onDuplicate(automation.id)}
            onDelete={() => onDelete(automation)}
            onDuplicateMany={(ids) => { void handleDuplicateMany(ids); }}
            onDeleteMany={(ids) => { void handleDeleteMany(ids); }}
          />
        ))}
      </div>
    </SortableList.Root>
  );
}
