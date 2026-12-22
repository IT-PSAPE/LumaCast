import { XCircle } from '@phosphor-icons/react';
import { useMemo } from 'react';
import type { Stage } from '@lumacast/composition';
import { Toolbar, useConfirm } from '@lumacast/ui';
import { useStagePlayback } from '../../../contexts/playback/playback-context';
import { useStageEditor } from '../../../contexts/asset-editor/asset-editor-context';
import { useWorkbench } from '../../../contexts/workbench-context';
import { useSessionLock } from '../../../contexts/session/session-store';
import { useProjectContent } from '../../../contexts/use-project-content';
import { useMultiSelection } from '@lumacast/selection';
import { filterByText } from '../../../utils/filter-by-text';
import { BinPanelLayout } from '@renderer/components/layout/collection-layout';
import { BinShell } from '@renderer/components/layout/bin-shell';
import { useBinControls } from '@renderer/components/controls/bin-controls';
import { StageCard } from './stage-card-body';
import { runSelectionActions, useMultiSelectionKeyHandler } from '@lumacast/selection';
import { useAssetBinShortcuts } from '../use-asset-bin-shortcuts';

export function StageBinPanel() {
  const { stages: allStages } = useProjectContent();
  const { currentStageId, setCurrentStageId } = useStagePlayback();
  const { setCurrentStageId: setEditorStageId, deleteStage, duplicateStage } = useStageEditor();
  const { actions: { setWorkbenchMode } } = useWorkbench();
  const { state: { searchValue, viewMode, grid } } = useBinControls();
  const showLocked = useSessionLock('show') !== null;
  const confirm = useConfirm();
  const gridSize = grid?.value ?? 3;

  const stages = useMemo(
    () => filterByText(allStages, searchValue, (stage: Stage) => [stage.name]),
    [allStages, searchValue],
  );
  const orderedIds = stages.map((stage) => stage.id);
  const selection = useMultiSelection(orderedIds, 'stages');
  const handleSelectionKeys = useMultiSelectionKeyHandler({
    selectedCount: selection.selectedIds.size,
    selectAll: selection.selectAll,
    clearSelection: selection.clearSelection,
  });
  const { handleBinKeys, panelProps } = useAssetBinShortcuts(handleSelectionKeys, {
    visibleIds: orderedIds, selectedIds: selection.selectedIds, canRename: true,
    onSelectAll: selection.selectAll, onClearSelection: selection.clearSelection, onDuplicate: handleDuplicateResource,
    onDelete: handleDeleteResource,
    onToggle: (id) => selection.select(id, { ctrlKey: true }),
  });

  function handleSelectionClick(id: string, modifiers: { shiftKey?: boolean; metaKey?: boolean; ctrlKey?: boolean }) {
    selection.select(id, modifiers);
    return Boolean(modifiers.shiftKey || modifiers.metaKey || modifiers.ctrlKey);
  }

  function handleContextMenuTarget(id: string) {
    if (!selection.selectedIds.has(id)) selection.select(id);
  }

  async function handleDeleteResource(clickedId: string) {
    const ids = selection.actionIds(clickedId);
    if (ids.length === 0) return;
    const nameById = new Map(stages.map((stage) => [stage.id, stage.name]));
    const ok = await confirm({
      title: ids.length === 1 ? `Delete "${nameById.get(ids[0]) ?? 'stage'}"?` : `Delete ${ids.length} stages?`,
      description: ids.length === 1
        ? 'This stage layout will be permanently removed.'
        : 'These stage layouts will be permanently removed.',
      confirmLabel: 'Delete',
      tone: 'danger',
    });
    if (ok) await runSelectionActions(ids, (id) => deleteStage(id));
  }

  function handleDuplicateResource(clickedId: string) {
    void runSelectionActions(selection.actionIds(clickedId), (id) => duplicateStage(id));
  }

  function handleActivate(id: string | null) {
    if (!showLocked) setCurrentStageId(id);
  }

  return (
    <BinShell>
      <Toolbar label="Stage" size="sm" variant="surface" inset="flush" className="justify-center">
        <Toolbar.Button
          icon
          variant="ghost"
          disabled={showLocked || !currentStageId}
          label="Clear stage"
          title="Clear stage"
          onClick={() => setCurrentStageId(null)}
        >
          <XCircle />
        </Toolbar.Button>
      </Toolbar>
      <BinShell.Content {...panelProps} data-shortcut-panel="assets" data-shortcut-selection={JSON.stringify([currentStageId, ...selection.selectedIds])} role="region" tabIndex={-1} aria-label="Stage layouts" onKeyDown={handleBinKeys}>
        <BinPanelLayout gridItemSize={gridSize} mode={viewMode} virtualize>
          {stages.map((stage) => (
            <StageCard
              key={stage.id}
              stage={stage}
              isActive={stage.id === currentStageId}
              isResourceSelected={selection.selectedIds.has(stage.id)}
              onActivate={handleActivate}
              onSelectionClick={handleSelectionClick}
              onContextMenuTarget={handleContextMenuTarget}
              onDeleteResource={handleDeleteResource}
              onDuplicateResource={handleDuplicateResource}
              onEdit={(id) => {
                setEditorStageId(id);
                handleActivate(id);
                setWorkbenchMode('stage-editor');
              }}
            />
          ))}
        </BinPanelLayout>
      </BinShell.Content>
    </BinShell>
  );
}
