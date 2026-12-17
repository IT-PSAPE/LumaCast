import { FileDropOverlay, MonitorStage, useStreamStudio, useWorkbenchContext } from '@lumacast/stream-studio';
import { Panel, SegmentedControl } from '@lumacast/ui';

/** Live shows Preview and Program side by side; Edit shows the previewed scene large, with selection handles. */
export type StreamView = 'live' | 'edit';

/** The previewed scene's name and the Live | Edit switch, over the monitors and their transition and media bar. */
export function CenterPanel({ view, onViewChange }: { view: StreamView; onViewChange: (view: StreamView) => void }) {
  const { runtime } = useWorkbenchContext();
  const { fileDrop } = useStreamStudio();
  return (
    <Panel>
      <Panel.Header>
        <Panel.HeaderContent>{runtime.activeScene.name}</Panel.HeaderContent>
        <Panel.HeaderActions>
          <SegmentedControl label="Scene view" value={view} onValueChange={(next) => onViewChange(next as StreamView)}>
            <SegmentedControl.Label value="live">Live</SegmentedControl.Label>
            <SegmentedControl.Label value="edit">Edit</SegmentedControl.Label>
          </SegmentedControl>
        </Panel.HeaderActions>
      </Panel.Header>
      <Panel.Body {...fileDrop.handlers} className="relative flex flex-col [&>section]:min-h-0 [&>section]:flex-1">
        <MonitorStage view={view === 'live' ? 'studio' : 'preview'} centered controls resizeHandle={false} />
        {fileDrop.isDragActive && <FileDropOverlay sceneName={runtime.activeScene.name} contained />}
      </Panel.Body>
    </Panel>
  );
}
