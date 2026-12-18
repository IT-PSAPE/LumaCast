import { useMemo } from 'react';
import type { Id } from '@lumacast/kernel';
import type { Automation, TriggerBinding } from '@lumacast/automation';
import { useConfirm } from '@lumacast/ui';
import { useWorkbench } from '../../contexts/workbench-context';
import { useMultiSelection } from '@lumacast/selection';
import { BinPanelLayout } from '@renderer/components/layout/collection-layout';
import { filterByText } from '../../utils/filter-by-text';
import { BinShell } from '@renderer/components/layout/bin-shell';
import { useBinControls } from '@renderer/components/controls/bin-controls';
import { useAutomation } from './automation-context';
import { AutomationCard } from './automation-card-body';
import { runSelectionActions, useMultiSelectionKeyHandler } from '@lumacast/selection';

export function AutomationBinPanel() {
  const { actions: { setWorkbenchMode } } = useWorkbench();
  const {
    state: { automations, bindings, currentAutomationId },
    actions: { setCurrentAutomationId, runAutomation, deleteAutomation, duplicateAutomation, updateAutomationFields, createBinding, deleteBinding },
  } = useAutomation();
  const { state: { searchValue, viewMode, grid } } = useBinControls();
  const confirm = useConfirm();
  const gridSize = grid?.value ?? 3;

  const filteredAutomations = useMemo(
    () => filterByText(automations, searchValue, (automation: Automation) => [automation.name, automation.description]),
    [automations, searchValue],
  );
  const orderedIds = filteredAutomations.map((automation) => automation.id);
  const selection = useMultiSelection(orderedIds, 'automations');
  const handleSelectionKeys = useMultiSelectionKeyHandler({
    selectedCount: selection.selectedIds.size,
    selectAll: selection.selectAll,
    clearSelection: selection.clearSelection,
  });

  function handleSelectionClick(id: Id, modifiers: { shiftKey?: boolean; metaKey?: boolean; ctrlKey?: boolean }) {
    selection.select(id, modifiers);
    return Boolean(modifiers.shiftKey || modifiers.metaKey || modifiers.ctrlKey);
  }

  function handleContextMenuTarget(id: Id) {
    if (!selection.selectedIds.has(id)) selection.select(id);
  }

  function handleOpenAutomation(id: Id) {
    setCurrentAutomationId(id);
    setWorkbenchMode('automation-editor');
  }

  async function handleDeleteAutomations(clickedId: Id) {
    const ids = selection.actionIds(clickedId);
    if (ids.length === 0) return;
    const nameById = new Map(filteredAutomations.map((automation) => [automation.id, automation.name]));
    const ok = await confirm({
      title: ids.length === 1 ? `Delete "${nameById.get(ids[0]) ?? 'automation'}"?` : `Delete ${ids.length} automations?`,
      description: ids.length === 1
        ? 'This automation will be permanently removed, along with the triggers that start it.'
        : 'These automations will be permanently removed, along with the triggers that start them.',
      confirmLabel: 'Delete',
      tone: 'danger',
    });
    if (ok) await runSelectionActions(ids, (id) => deleteAutomation(id));
  }

  async function handleDuplicateAutomations(clickedId: Id) {
    await runSelectionActions(selection.actionIds(clickedId), (id) => duplicateAutomation(id));
  }

  const startupBindingsByAutomation = useMemo(() => {
    const map = new Map<Id, TriggerBinding>();
    for (const binding of bindings) {
      if (binding.triggerType === 'app.startup' && binding.targetType === 'automation') {
        map.set(binding.targetId, binding);
      }
    }
    return map;
  }, [bindings]);

  async function toggleRunOnStartup(automationId: Id) {
    const existing = startupBindingsByAutomation.get(automationId);
    if (existing) {
      await deleteBinding(existing.id);
    } else {
      await createBinding({ triggerType: 'app.startup', sourceId: null, targetType: 'automation', targetId: automationId });
    }
  }

  return (
    <BinShell>
      <BinShell.Content data-shortcuts-scope="ignore" onKeyDown={handleSelectionKeys}>
        <BinPanelLayout gridItemSize={gridSize} mode={viewMode} virtualize>
          {filteredAutomations.map((automation) => (
            <AutomationCard
              key={automation.id}
              automation={automation}
              isSelected={automation.id === currentAutomationId}
              isResourceSelected={selection.selectedIds.has(automation.id)}
              runsOnStartup={startupBindingsByAutomation.has(automation.id)}
              onSelect={setCurrentAutomationId}
              onSelectionClick={handleSelectionClick}
              onContextMenuTarget={handleContextMenuTarget}
              onOpen={handleOpenAutomation}
              onRunAutomation={runAutomation}
              onDeleteAutomation={handleDeleteAutomations}
              onDuplicateAutomation={handleDuplicateAutomations}
              onToggleRunOnStartup={toggleRunOnStartup}
              // updateAutomationFields → updateAutomation rejects when the automation no longer
              // exists (#214); mutatePatch has already reported the failure (#221),
              // so absorb the rethrow here.
              onRename={(name) => { void updateAutomationFields(automation.id, { name }).catch(() => undefined); }}
            />
          ))}
        </BinPanelLayout>
      </BinShell.Content>
    </BinShell>
  );
}
