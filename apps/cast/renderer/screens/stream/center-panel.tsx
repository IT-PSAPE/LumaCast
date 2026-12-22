import { SquareSplitHorizontal } from '@phosphor-icons/react';
import { FileDropOverlay, MonitorStage, useStreamStudio, useWorkbenchContext, type MonitorView } from '@lumacast/stream-studio';
import { Button, Panel, SegmentedControl } from '@lumacast/ui';

/** Live shows the monitors; Edit shows the scene being edited large, with selection handles. */
export type StreamView = 'live' | 'edit';

/**
 * With Studio Mode on, Live pairs Preview with Program and Edit works on Preview. With it off there is only Program,
 * so both views show it and every change is on air at once.
 */
function monitorView(view: StreamView, studioMode: boolean): MonitorView {
  if (!studioMode) return 'program';
  return view === 'live' ? 'studio' : 'preview';
}

/** The scene's name, Studio Mode and the Live | Edit switch, over the monitors and their transition and media bar. */
export function CenterPanel({ view, onViewChange }: { view: StreamView; onViewChange: (view: StreamView) => void }) {
  const { runtime, features: { scenes }, lockedReason } = useWorkbenchContext();
  const { studioMode } = runtime.project;
  const { fileDrop } = useStreamStudio();
  return (
    <Panel>
      <Panel.Header>
        <Panel.HeaderContent>{runtime.activeScene.name}</Panel.HeaderContent>
        <Panel.HeaderActions className="gap-2">
          <Button size="md" variant="ghost" pressed={studioMode} disabled={Boolean(lockedReason) || scenes.transition !== null} onClick={scenes.toggleStudioMode}>
            <SquareSplitHorizontal className="size-icon-md" aria-hidden="true" />
            Studio mode
          </Button>
          <SegmentedControl label="Scene view" value={view} onValueChange={(next) => onViewChange(next as StreamView)}>
            <SegmentedControl.Label value="live">Live</SegmentedControl.Label>
            <SegmentedControl.Label value="edit">Edit</SegmentedControl.Label>
          </SegmentedControl>
        </Panel.HeaderActions>
      </Panel.Header>
      <Panel.Body {...fileDrop.handlers} className="relative flex flex-col [&>section]:min-h-0 [&>section]:flex-1">
        <MonitorStage view={monitorView(view, studioMode)} centered controls resizeHandle={false} />
        {fileDrop.isDragActive && <FileDropOverlay sceneName={runtime.activeScene.name} contained />}
      </Panel.Body>
    </Panel>
  );
}
