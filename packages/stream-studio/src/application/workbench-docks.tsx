import { getStreamKey, getStreamService, updateStreamServiceSettings } from '@lumacast/stream-model';
import { dockColumnsMinWidth, dockColumnsTemplate, dockGridColumn } from '../layout/workbench-layout';
import { formatElapsed } from '../shared/format-elapsed';
import { friendlyError } from '../shared/friendly-error';
import { ScenesDock } from '../docks/scenes-dock';
import { SceneThumbnail } from '../docks/scene-thumbnail';
import { ConnectedMixerDock } from './mixer-panel';
import { ConnectedSourcesDock } from './sources-dock';
import { YouTubeDock } from '../docks/youtube-dock';
import { ZoomDock } from '../docks/zoom-dock';
import { ControlsDock } from '../docks/controls-dock';
import type { UseWorkbenchLayoutResult } from '../features/workbench';
import { useLiveFigures } from './live-figures';
import { useWorkbenchContext } from './workbench-context';

function dockStyle(workbench: UseWorkbenchLayoutResult, dockId: Parameters<typeof dockGridColumn>[1]) {
  return {
    gridColumn: dockGridColumn(workbench.workbenchLayout, dockId) ?? undefined,
    opacity: workbench.dockDragOpacity(dockId),
  };
}

function dockDivider(dockId: string, lastDockId: string | undefined) {
  return lastDockId === dockId ? 'none' as const : 'end' as const;
}

export function WorkbenchDocks() {
  const { api, platform, working, workbench, features, runtime, actions } = useWorkbenchContext();
  const { project, liveScene, runtimeDraftProject, videoElements, imageElements, providerOperationCount,
    onThumbnailVisibilityChange } = runtime;
  const { clockNow, recordingDuration } = useLiveFigures();
  const { workspace, capture, scenes, program, multiview, recording, streaming, replayBuffer, ndi } = features;
  const visibleDockIds = workbench.visibleDockIds;
  const lastDockId = visibleDockIds[visibleDockIds.length - 1];

  return <>
    <div className="workbench-docks">
      <div className="workbench-docks-grid" style={{ gridTemplateColumns: dockColumnsTemplate(workbench.workbenchLayout) ?? undefined, minWidth: dockColumnsMinWidth(workbench.workbenchLayout) }}>
        {visibleDockIds.includes('scenes') && <ScenesDock
          style={dockStyle(workbench, 'scenes')}
          divider={dockDivider('scenes', lastDockId)}
          resizer={workbench.resizerForDock('scenes')}
          onHide={() => workbench.toggleDock('scenes')}
          platform={platform}
          scenes={project.scenes}
          activeSceneId={project.activeSceneId}
          liveSceneId={liveScene.id}
          selectionScopeKey={workspace.activeCollectionId}
          onAddScene={scenes.addScene}
          onChooseScene={scenes.chooseScene}
          setSceneNameDraft={scenes.setSceneNameDraft}
          setSceneDialog={scenes.setSceneDialog}
          working={working}
          onDuplicateScene={(sceneId) => void scenes.duplicateActiveScene(sceneId)}
          studioMode={project.studioMode}
          onTransitionScene={scenes.transitionScene}
          canTransitionScene={program.canTransition}
          renderThumbnail={(scene) => <SceneThumbnail
            onVisibilityChange={onThumbnailVisibilityChange}
            project={runtimeDraftProject}
            scene={runtimeDraftProject.scenes.find((item) => item.id === scene.id)!}
            videoElements={videoElements}
            imageElements={imageElements}
            meterLevels={capture.meterLevels}
          />}
          onOpenProjector={multiview.openProjector}
          onRenameScene={scenes.renameScene}
          onReorderScenes={scenes.reorderScenes}
          onRequestDeleteScenes={scenes.deleteScenes}
        />}

        {visibleDockIds.includes('sources') && <ConnectedSourcesDock />}

        {visibleDockIds.includes('mixer') && <ConnectedMixerDock
          style={dockStyle(workbench, 'mixer')}
          divider={dockDivider('mixer', lastDockId)}
          resizer={workbench.resizerForDock('mixer')}
          onHide={() => workbench.toggleDock('mixer')}
        />}

        {visibleDockIds.includes('youtube') && <YouTubeDock
          api={api}
          style={dockStyle(workbench, 'youtube')}
          divider={dockDivider('youtube', lastDockId)}
          resizer={workbench.resizerForDock('youtube')}
          onHide={() => workbench.toggleDock('youtube')}
          settings={streaming.streamServiceSettings}
          onChange={(next) => {
            if (!streaming.isOutputActive('youtube')) streaming.setStreamServiceSettings((current) => updateStreamServiceSettings(current, {
              service: 'youtube', serverId: next.serverId, streamKey: getStreamKey(next), youtube: next.youtube,
              legacyKeyNeedsReentry: next.legacyKeyNeedsReentry,
            }));
          }}
          status={streaming.outputStatuses.youtube ?? { state: 'stopped' }}
          selectionLocked={streaming.isOutputActive('youtube')}
          onOperationStart={actions.beginProviderOperation}
          activeOutputs={streaming.activeOutputIds.map((id) => ({ id, status: streaming.outputStatuses[id] ?? { state: 'connecting' } }))}
          streamingStartedAt={streaming.outputStartedAt.youtube ?? null}
          now={clockNow}
          onGoLive={() => streaming.goLiveForService('youtube')}
          onStopStreaming={streaming.stopStreaming}
          onOpenDashboard={() => {
            const dashboardUrl = getStreamService('youtube').dashboardUrl;
            if (dashboardUrl) void api.openExternal(dashboardUrl).catch((error) => actions.setActionError(`Could not open YouTube Studio: ${friendlyError(error)}`));
          }}
        />}

        {visibleDockIds.includes('zoom') && <ZoomDock
          api={api}
          style={dockStyle(workbench, 'zoom')}
          divider={dockDivider('zoom', lastDockId)}
          resizer={workbench.resizerForDock('zoom')}
          onHide={() => workbench.toggleDock('zoom')}
          settings={streaming.streamServiceSettings}
          onChange={(next) => {
            if (!streaming.isOutputActive('zoom')) streaming.setStreamServiceSettings((current) => ({ ...current, zoom: next.zoom }));
          }}
          status={streaming.outputStatuses.zoom ?? { state: 'stopped' }}
          selectionLocked={streaming.isOutputActive('zoom')}
          onOperationStart={actions.beginProviderOperation}
          streamingStartedAt={streaming.outputStartedAt.zoom ?? null}
          now={clockNow}
          onGoLive={() => streaming.goLiveForService('zoom')}
          onStopStreaming={() => streaming.stopStreaming('zoom')}
        />}

        {visibleDockIds.includes('controls') && <ControlsDock
          ndiSending={ndi.studioOwnsSender && ndi.sending}
          ndiStarting={ndi.studioOwnsSender && ndi.starting}
          ndiStopping={ndi.studioOwnsSender && ndi.stopping}
          onOpenNdiOutput={actions.openNdiOutput}
          style={dockStyle(workbench, 'controls')}
          divider={dockDivider('controls', lastDockId)}
          resizer={workbench.resizerForDock('controls')}
          onHide={() => workbench.toggleDock('controls')}
          working={working}
          streamingStartDisabled={providerOperationCount > 0}
          streamOutputs={Object.entries(streaming.outputStatuses)
            .filter(([, status]) => status.state !== 'stopped')
            .map(([id, status]) => ({
              id,
              label: id === 'youtube' ? 'YouTube' : id === 'zoom' ? 'Zoom' : 'Output',
              status,
              duration: formatElapsed(streaming.outputStartedAt[id] === undefined ? 0 : clockNow - streaming.outputStartedAt[id], 'full'),
            }))}
          onGoLive={actions.startSelectedDestinations}
          canStartMore={(Boolean(streaming.streamServiceSettings.youtube.broadcastId) && !streaming.isOutputActive('youtube'))
            || (Boolean(streaming.streamServiceSettings.zoom.selectedMeetingId) && !streaming.isOutputActive('zoom'))}
          onStopStreaming={(outputId) => streaming.stopStreaming(outputId)}
          recordingFinalizing={recording.recordingFinalizing}
          recordingStartedAt={recording.recordingStartedAt}
          recordingPausedAt={recording.recordingPausedAt}
          onStartRecording={() => void recording.startRecording()}
          onPauseRecording={recording.pauseRecording}
          onResumeRecording={recording.resumeRecording}
          onStopRecording={recording.stopRecording}
          replayBufferStartedAt={replayBuffer.replayBufferStartedAt}
          onStartReplayBuffer={() => void replayBuffer.startReplayBuffer()}
          onStopReplayBuffer={replayBuffer.stopReplayBuffer}
          canSaveReplay={replayBuffer.canSaveReplay}
          onSaveReplay={() => void replayBuffer.saveReplay()}
          recordingDuration={recordingDuration}
        />}
      </div>
    </div>
    {workbench.dockDrag && <div className="dock-drop-indicator" style={{ left: workbench.dockDrag.left, top: workbench.dockDrag.top, height: workbench.dockDrag.height }} />}
  </>;
}
