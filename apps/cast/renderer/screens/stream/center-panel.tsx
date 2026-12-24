import { SquareSplitHorizontal } from '@phosphor-icons/react';
import { FileDropOverlay, MonitorStage, useStreamStudio, useWorkbenchContext } from '@lumacast/stream-studio';
import { Button, Panel } from '@lumacast/ui';

/**
 * The scene's name and Studio Mode over the monitors and their bar. Preview is where a scene is edited; Program is
 * only watched. With Studio Mode off there is only Program, and scenes are edited in their own dialog.
 */
export function CenterPanel() {
  const { runtime, features: { scenes }, lockedReason } = useWorkbenchContext();
  const { studioMode } = runtime.project;
  const { fileDrop } = useStreamStudio();
  return (
    <Panel>
      <Panel.Header>
        <Panel.HeaderContent>{studioMode ? runtime.activeScene.name : runtime.liveScene.name}</Panel.HeaderContent>
        <Panel.HeaderActions>
          <Button size="md" pressed={studioMode} disabled={Boolean(lockedReason) || scenes.transition !== null} onClick={scenes.toggleStudioMode}>
            <SquareSplitHorizontal className="size-icon-md" aria-hidden="true" />
            Studio mode
          </Button>
        </Panel.HeaderActions>
      </Panel.Header>
      <Panel.Body {...(studioMode ? fileDrop.handlers : {})} className="relative flex flex-col [&>section]:min-h-0 [&>section]:flex-1">
        <MonitorStage view={studioMode ? 'studio' : 'program'} programEditable={false} centered controls resizeHandle={false} />
        {studioMode && fileDrop.isDragActive && <FileDropOverlay sceneName={runtime.activeScene.name} contained />}
      </Panel.Body>
    </Panel>
  );
}
