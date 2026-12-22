import { FilmStrip, Image, PencilSimple, SpeakerX, Square, Stack, XCircle } from '@phosphor-icons/react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Button, DropdownMenu, Panel, Tabs, Toolbar, DotsThree, Plus, TextAlignLeft } from '@lumacast/ui';
import { useNavigation } from '../../contexts/navigation-context';
import { useOverlayEditor, useStageEditor } from '../../contexts/asset-editor/asset-editor-context';
import { useAudio, usePresentationLayers, useStagePlayback } from '../../contexts/playback/playback-context';
import { useWorkbench } from '../../contexts/workbench-context';
import { admitLive, useSessionLock } from '../../contexts/session/session-store';
import type { ResourceDrawerViewMode } from '../../types/ui';
import { OverlayBinPanel } from '../../features/assets';
import { StageBinPanel } from '../../features/assets';
import { AutomationBinPanel } from '../../features/automation';
import { useAutomation } from '../../features/automation';
import { dispatchAutomationTriggerEvent } from '../../utils/automation-events';
import { useClearAllOutput } from '../../hooks/use-clear-all-output';
import { useGridSize } from '../../hooks/use-grid-size';
import { BinControlsProvider, BinControlsSearchField, BinControlsViewOptions, type BinGridConfig } from '@renderer/components/controls/bin-controls';
import { ProgramModeHeader } from '../../features/playback';
import { SurfacesArea } from '../../features/playback';
import { TimersPanel } from '../../features/playback';
import { SessionLockLine } from '../../features/session';

type BottomTab = 'overlays' | 'stage' | 'automations' | 'timers';

const ASSET_TAB_CONTROLS = {
  overlays: { search: 'Search overlays…', addLabel: 'Add overlay', editLabel: 'Edit overlays', editor: 'overlay-editor' },
  stage: { search: 'Search stages…', addLabel: 'Add stage', editLabel: 'Edit stages', editor: 'stage-editor' },
  automations: { search: 'Search automations…', addLabel: 'Add automation', editLabel: 'Edit automations', editor: 'automation-editor' },
} as const;

export function ProgramPanel() {
  const { clearLayer, mediaLayerAsset, videoLayerAsset, contentLayerVisible, activeOverlays, overlayMode, setOverlayMode } = usePresentationLayers();
  const { currentOutputItemRef } = useNavigation();
  const audio = useAudio();
  const { createOverlay } = useOverlayEditor();
  const { createStage } = useStageEditor();
  const { setCurrentStageId: setPlaybackStageId } = useStagePlayback();
  const { actions: { setWorkbenchMode } } = useWorkbench();
  const [bottomTab, setBottomTab] = useState<BottomTab>('overlays');
  const { actions: { createAutomation, cancelActiveAutomations } } = useAutomation();
  const showLocked = useSessionLock('show') !== null;
  const automationLocked = useSessionLock('automation') !== null;
  const mediaActive = Boolean(mediaLayerAsset);
  const videoActive = Boolean(videoLayerAsset);
  const contentActive = contentLayerVisible && Boolean(currentOutputItemRef);
  const overlayActive = activeOverlays.length > 0;
  const audioActive = Boolean(audio.currentAudioAssetId);
  const canClearAll = mediaActive || videoActive || contentActive || overlayActive || audioActive;

  // Bin-controls state: per-bottom-tab view mode plus transient search that clears on tab switch.
  // Each grid key is read exactly once here, mirroring resource-drawer's pattern.
  const [bottomViewModes, setBottomViewModes] = useState<Record<BottomTab, ResourceDrawerViewMode>>({
    overlays: 'grid',
    stage: 'grid',
    automations: 'grid',
    timers: 'list',
  });
  const [searchValue, setSearchValue] = useState('');
  const overlayGrid = useGridSize('lumacast.grid-size.overlay-bin', 3, 2, 4);
  const stageGrid = useGridSize('lumacast.grid-size.stage-bin', 3, 2, 4);
  const automationGrid = useGridSize('lumacast.grid-size.automation-bin', 3, 2, 4);

  useEffect(() => {
    setSearchValue('');
  }, [bottomTab]);

  const viewMode = bottomViewModes[bottomTab];
  const setViewMode = useCallback((mode: ResourceDrawerViewMode) => {
    setBottomViewModes((prev) => ({ ...prev, [bottomTab]: mode }));
  }, [bottomTab]);

  const grid: BinGridConfig | null = useMemo(() => {
    switch (bottomTab) {
      case 'overlays':
        return { value: overlayGrid.gridSize, min: overlayGrid.min, max: overlayGrid.max, step: overlayGrid.step, onChange: overlayGrid.setGridSize };
      case 'stage':
        return { value: stageGrid.gridSize, min: stageGrid.min, max: stageGrid.max, step: stageGrid.step, onChange: stageGrid.setGridSize };
      case 'automations':
        return { value: automationGrid.gridSize, min: automationGrid.min, max: automationGrid.max, step: automationGrid.step, onChange: automationGrid.setGridSize };
      case 'timers':
        // Timers render as a flat list, never a card grid — no size/view toggle applies.
        return null;
    }
  }, [bottomTab, overlayGrid.gridSize, overlayGrid.min, overlayGrid.max, overlayGrid.step, overlayGrid.setGridSize, stageGrid.gridSize, stageGrid.min, stageGrid.max, stageGrid.step, stageGrid.setGridSize, automationGrid.gridSize, automationGrid.min, automationGrid.max, automationGrid.step, automationGrid.setGridSize]);

  function handleClearMedia() { clearLayer('media'); }
  function handleClearVideo() { clearLayer('video'); }
  // Clearing content blanks the live slide. Signal "no slide live" so slide-/
  // deck-item-scoped automation runs are swept (same path as advancing off a slide).
  // Only the operator clear buttons do this — the layer.clear/clearAll *cues*
  // call clearLayer directly and must not sweep, or an automation would cancel itself.
  function handleClearContent() {
    if (!admitLive({ type: 'layer.clear', layer: 'content' })) return;
    clearLayer('content');
    dispatchAutomationTriggerEvent({ triggerType: 'slide.activate', sourceId: null });
  }
  function handleClearOverlay() { clearLayer('overlay'); }
  function handleClearAudio() { audio.clearAudio(); }
  const handleClearAll = useClearAllOutput();

  function handleOverlayModeToggle() {
    setOverlayMode(overlayMode === 'single' ? 'multiple' : 'single');
  }

  function handleCreateOverlay() {
    void createOverlay().then(() => {
      setWorkbenchMode('overlay-editor');
    });
  }

  function handleCreateStage() {
    void createStage().then((newStageId) => {
      if (newStageId && !showLocked) setPlaybackStageId(newStageId);
      setWorkbenchMode('stage-editor');
    });
  }

  function handleCreateAutomation() {
    void createAutomation().then(() => {
      setWorkbenchMode('automation-editor');
    });
  }

  function handleTabChange(value: string) {
    if (value === 'overlays' || value === 'stage' || value === 'automations' || value === 'timers') setBottomTab(value);
  }

  const createAsset = { overlays: handleCreateOverlay, stage: handleCreateStage, automations: handleCreateAutomation };

  return (
    <Panel divider="start">
      <ProgramModeHeader />
      <SurfacesArea />
      <SessionLockLine controls="show" className="shrink-0 px-3 py-2" />
      <Toolbar label="Clear layers" size="sm" variant="surface" inset="flush" distribution="equal" iconTone="brand" data-shortcuts-scope="ignore">
        <Toolbar.Button icon variant="ghost" disabled={showLocked || !canClearAll} label="Clear all layers" title="Clear all layers" onClick={handleClearAll}>
          <XCircle />
        </Toolbar.Button>
        <Toolbar.Separator />
        <Toolbar.Button icon variant="ghost" disabled={showLocked || !mediaActive} label="Clear media layer" title="Clear media layer" onClick={handleClearMedia}>
          <Image />
        </Toolbar.Button>
        <Toolbar.Separator />
        <Toolbar.Button icon variant="ghost" disabled={showLocked || !videoActive} label="Clear video layer" title="Clear video layer" onClick={handleClearVideo}>
          <FilmStrip />
        </Toolbar.Button>
        <Toolbar.Separator />
        <Toolbar.Button icon variant="ghost" disabled={showLocked || !contentActive} label="Clear content layer" title="Clear content layer" onClick={handleClearContent}>
          <TextAlignLeft />
        </Toolbar.Button>
        <Toolbar.Separator />
        <Toolbar.Button icon variant="ghost" disabled={showLocked || !overlayActive} label="Clear overlays" title="Clear overlays" onClick={handleClearOverlay}>
          <Stack />
        </Toolbar.Button>
        <Toolbar.Separator />
        <Toolbar.Button icon variant="ghost" disabled={showLocked || !audioActive} label="Clear audio" title="Clear audio" onClick={handleClearAudio}>
          <SpeakerX />
        </Toolbar.Button>
      </Toolbar>
      <Tabs value={bottomTab} className="contents" onValueChange={handleTabChange}>
        <BinControlsProvider
          searchValue={searchValue}
          onSearchChange={setSearchValue}
          viewMode={viewMode}
          onViewModeChange={setViewMode}
          grid={grid}
        >
          <Tabs.List aria-label="Bottom panel" className="min-w-0 shrink-0 overflow-x-auto scrollbar-hidden [&>*]:shrink-0">
            <Tabs.Tab value="overlays">Overlays</Tabs.Tab>
            <Tabs.Tab value="stage">Stage</Tabs.Tab>
            <Tabs.Tab value="automations">Automations</Tabs.Tab>
            <Tabs.Tab value="timers">Timers</Tabs.Tab>
          </Tabs.List>
          {bottomTab !== 'timers' && (
            <Panel.Subheader>
              <div className="ml-auto w-full min-w-0 max-w-width-md">
                <BinControlsSearchField placeholder={ASSET_TAB_CONTROLS[bottomTab].search} />
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <Button.Icon label={ASSET_TAB_CONTROLS[bottomTab].addLabel} onClick={createAsset[bottomTab]}>
                  <Plus />
                </Button.Icon>
                <DropdownMenu
                  align="end"
                  className="min-w-64"
                  trigger={<Button.Icon label="More actions" variant="ghost" size="md"><DotsThree /></Button.Icon>}
                >
                  <DropdownMenu.Item
                    label={ASSET_TAB_CONTROLS[bottomTab].editLabel}
                    icon={<PencilSimple />}
                    onSelect={() => setWorkbenchMode(ASSET_TAB_CONTROLS[bottomTab].editor)}
                  />
                  {bottomTab === 'overlays' && (
                    <DropdownMenu.Item
                      label="Allow multiple overlays"
                      checked={overlayMode === 'multiple'}
                      disabled={showLocked}
                      onSelect={handleOverlayModeToggle}
                    />
                  )}
                  {bottomTab === 'automations' && (
                    <DropdownMenu.Item label="Cancel active automations" icon={<Square />} disabled={automationLocked} onSelect={cancelActiveAutomations} />
                  )}
                  <DropdownMenu.Separator />
                  <BinControlsViewOptions />
                </DropdownMenu>
              </div>
            </Panel.Subheader>
          )}
          <Tabs.Panel value="overlays" className="flex flex-1 min-h-0 w-full">
            <Panel.Body className="flex flex-col scrollbar-hidden">
              <OverlayBinPanel />
            </Panel.Body>
          </Tabs.Panel>
          <Tabs.Panel value="stage" className="flex flex-1 min-h-0 w-full">
            <Panel.Body className="flex flex-col scrollbar-hidden">
              <StageBinPanel />
            </Panel.Body>
          </Tabs.Panel>
          <Tabs.Panel value="automations" className="flex flex-1 min-h-0 w-full">
            <Panel.Body className="flex flex-col scrollbar-hidden">
              <SessionLockLine controls="automation" className="shrink-0 px-3 py-2" />
              <AutomationBinPanel />
            </Panel.Body>
          </Tabs.Panel>
          <Tabs.Panel value="timers" className="flex flex-1 min-h-0 w-full">
            <Panel.Body className="flex flex-col scrollbar-hidden">
              <TimersPanel />
            </Panel.Body>
          </Tabs.Panel>
        </BinControlsProvider>
      </Tabs>
    </Panel>
  );
}
