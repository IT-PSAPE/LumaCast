import { useCallback, useEffect, useMemo, useState } from 'react';
import { AlignLeft, Ellipsis, Film, Image, Layers2, Pencil, Plus, Square, VolumeX, XCircle } from 'lucide-react';
import { Button, DropdownMenu, Panel, Tabs, Toolbar } from '@lumacast/ui';
import { LumaCastPanel } from '@renderer/components/layout/panel';
import { useNavigation } from '../../contexts/navigation-context';
import { useOverlayEditor, useStageEditor } from '../../contexts/asset-editor/asset-editor-context';
import { useAudio, usePresentationLayers, useStagePlayback } from '../../contexts/playback/playback-context';
import { useWorkbench } from '../../contexts/workbench-context';
import type { ResourceDrawerViewMode } from '../../types/ui';
import { OverlayBinPanel } from '../../features/assets';
import { StageBinPanel } from '../../features/assets';
import { MacroBinPanel } from '../../features/automation';
import { useAutomation } from '../../features/automation';
import { dispatchAutomationTriggerEvent } from '../../utils/automation-events';
import { useClearAllOutput } from '../../hooks/use-clear-all-output';
import { useGridSize } from '../../hooks/use-grid-size';
import { BinControlsProvider, BinControlsSearchField, BinControlsViewOptions, type BinGridConfig } from '@renderer/components/controls/bin-controls';
import { ProgramModeHeader } from '../../features/playback';
import { SurfacesArea } from '../../features/playback';
import { TimersPanel } from '../../features/playback';

type BottomTab = 'overlays' | 'stage' | 'macros' | 'timers';

const ASSET_TAB_CONTROLS = {
  overlays: { search: 'Search overlays…', addLabel: 'Add overlay', editLabel: 'Edit overlays', editor: 'overlay-editor' },
  stage: { search: 'Search stages…', addLabel: 'Add stage', editLabel: 'Edit stages', editor: 'stage-editor' },
  macros: { search: 'Search macros…', addLabel: 'Add macro', editLabel: 'Edit macros', editor: 'macro-editor' },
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
  const { actions: { createMacro, cancelActiveMacros } } = useAutomation();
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
    macros: 'grid',
    timers: 'list',
  });
  const [searchValue, setSearchValue] = useState('');
  const overlayGrid = useGridSize('lumacast.grid-size.overlay-bin', 3, 2, 4);
  const stageGrid = useGridSize('lumacast.grid-size.stage-bin', 3, 2, 4);
  const macroGrid = useGridSize('lumacast.grid-size.macro-bin', 3, 2, 4);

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
      case 'macros':
        return { value: macroGrid.gridSize, min: macroGrid.min, max: macroGrid.max, step: macroGrid.step, onChange: macroGrid.setGridSize };
      case 'timers':
        // Timers render as a flat list, never a card grid — no size/view toggle applies.
        return null;
    }
  }, [bottomTab, overlayGrid.gridSize, overlayGrid.min, overlayGrid.max, overlayGrid.step, overlayGrid.setGridSize, stageGrid.gridSize, stageGrid.min, stageGrid.max, stageGrid.step, stageGrid.setGridSize, macroGrid.gridSize, macroGrid.min, macroGrid.max, macroGrid.step, macroGrid.setGridSize]);

  function handleClearMedia() { clearLayer('media'); }
  function handleClearVideo() { clearLayer('video'); }
  // Clearing content blanks the live slide. Signal "no slide live" so slide-/
  // deck-item-scoped macro runs are swept (same path as advancing off a slide).
  // Only the operator clear buttons do this — the layer.clear/clearAll *cues*
  // call clearLayer directly and must not sweep, or a macro would cancel itself.
  function handleClearContent() {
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
      if (newStageId) setPlaybackStageId(newStageId);
      setWorkbenchMode('stage-editor');
    });
  }

  function handleCreateMacro() {
    void createMacro().then(() => {
      setWorkbenchMode('macro-editor');
    });
  }

  function handleTabChange(value: string) {
    if (value === 'overlays' || value === 'stage' || value === 'macros' || value === 'timers') setBottomTab(value);
  }

  const createAsset = { overlays: handleCreateOverlay, stage: handleCreateStage, macros: handleCreateMacro };

  return (
    <LumaCastPanel.Root className="h-full border-l border-secondary">
      <LumaCastPanel.Group>
        <ProgramModeHeader />
        <SurfacesArea />
        <Toolbar label="Clear layers" size="sm" variant="surface" distribution="equal" iconTone="brand" data-shortcuts-scope="ignore">
          <Toolbar.Button icon size="sm" variant="ghost" disabled={!canClearAll} label="Clear all layers" title="Clear all layers" onClick={handleClearAll}>
            <XCircle />
          </Toolbar.Button>
          <Toolbar.Button icon size="sm" variant="ghost" disabled={!mediaActive} label="Clear media layer" title="Clear media layer" onClick={handleClearMedia}>
            <Image />
          </Toolbar.Button>
          <Toolbar.Button icon size="sm" variant="ghost" disabled={!videoActive} label="Clear video layer" title="Clear video layer" onClick={handleClearVideo}>
            <Film />
          </Toolbar.Button>
          <Toolbar.Button icon size="sm" variant="ghost" disabled={!contentActive} label="Clear content layer" title="Clear content layer" onClick={handleClearContent}>
            <AlignLeft />
          </Toolbar.Button>
          <Toolbar.Button icon size="sm" variant="ghost" disabled={!overlayActive} label="Clear overlays" title="Clear overlays" onClick={handleClearOverlay}>
            <Layers2 />
          </Toolbar.Button>
          <Toolbar.Button icon size="sm" variant="ghost" disabled={!audioActive} label="Clear audio" title="Clear audio" onClick={handleClearAudio}>
            <VolumeX />
          </Toolbar.Button>
        </Toolbar>
      </LumaCastPanel.Group>
      <LumaCastPanel.Group className="min-h-0 flex-1">
        <Tabs value={bottomTab} variant="plain" className="contents" onValueChange={handleTabChange}>
          <BinControlsProvider
            searchValue={searchValue}
            onSearchChange={setSearchValue}
            viewMode={viewMode}
            onViewModeChange={setViewMode}
            grid={grid}
          >
            <Panel.Subheader className="w-full">
              <Tabs.List aria-label="Bottom panel" className="mr-auto gap-2 min-w-0 overflow-x-auto [&>*]:shrink-0">
                <Tabs.Tab value="overlays">Overlays</Tabs.Tab>
                <Tabs.Tab value="stage">Stage</Tabs.Tab>
                <Tabs.Tab value="macros">Macros</Tabs.Tab>
                <Tabs.Tab value="timers">Timers</Tabs.Tab>
              </Tabs.List>
            </Panel.Subheader>
            {bottomTab !== 'timers' && (
              <Panel.Subheader className="w-full">
                <div className="ml-auto w-full min-w-0 max-w-xs">
                  <BinControlsSearchField placeholder={ASSET_TAB_CONTROLS[bottomTab].search} />
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <Button.Icon label={ASSET_TAB_CONTROLS[bottomTab].addLabel} onClick={createAsset[bottomTab]}>
                    <Plus />
                  </Button.Icon>
                  <DropdownMenu
                    align="end"
                    className="min-w-64"
                    trigger={<Button.Icon label="More actions" variant="ghost" size="sm" className="*:size-4"><Ellipsis /></Button.Icon>}
                  >
                    <DropdownMenu.Item
                      label={ASSET_TAB_CONTROLS[bottomTab].editLabel}
                      icon={<Pencil />}
                      onSelect={() => setWorkbenchMode(ASSET_TAB_CONTROLS[bottomTab].editor)}
                    />
                    {bottomTab === 'overlays' && (
                      <DropdownMenu.Item
                        label="Allow multiple overlays"
                        checked={overlayMode === 'multiple'}
                        onSelect={handleOverlayModeToggle}
                      />
                    )}
                    {bottomTab === 'macros' && (
                      <DropdownMenu.Item label="Cancel active macros" icon={<Square />} onSelect={cancelActiveMacros} />
                    )}
                    <DropdownMenu.Separator />
                    <BinControlsViewOptions />
                  </DropdownMenu>
                </div>
              </Panel.Subheader>
            )}
            <Tabs.Panel value="overlays" className="flex flex-1 min-h-0 w-full">
              <LumaCastPanel.Content className="flex min-h-0 flex-1">
                <OverlayBinPanel />
              </LumaCastPanel.Content>
            </Tabs.Panel>
            <Tabs.Panel value="stage" className="flex flex-1 min-h-0 w-full">
              <LumaCastPanel.Content className="flex min-h-0 flex-1">
                <StageBinPanel />
              </LumaCastPanel.Content>
            </Tabs.Panel>
            <Tabs.Panel value="macros" className="flex flex-1 min-h-0 w-full">
              <LumaCastPanel.Content className="flex min-h-0 flex-1">
                <MacroBinPanel />
              </LumaCastPanel.Content>
            </Tabs.Panel>
            <Tabs.Panel value="timers" className="flex flex-1 min-h-0 w-full">
              <LumaCastPanel.Content className="flex min-h-0 flex-1">
                <TimersPanel />
              </LumaCastPanel.Content>
            </Tabs.Panel>
          </BinControlsProvider>
        </Tabs>
      </LumaCastPanel.Group>
    </LumaCastPanel.Root>
  );
}
