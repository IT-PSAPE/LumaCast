// The main editing layout: top bar, a middle row (canvas + inspector), and
// the timeline along the bottom. Also owns the window-wide drag-and-drop
// route (dropping a file anywhere admits it and routes it by kind), since
// that's shell chrome, not any one feature's concern.
import { useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { ResizeHandle, Button } from '@lumacast/ui';
import { AudioElement } from '../features/playback';
import { PreviewCanvas } from '../features/canvas';
import { Timeline } from '../features/timeline';
import { Inspector } from '../features/inspector';
import { ErrorBoundary } from '../components/error-boundary';
import { importAudio, importBackground, importDroppedFiles, relinkAudio, relinkBackground } from './media-import';
import { TopBar } from './top-bar';

const INSPECTOR_DEFAULT_WIDTH = 320;

function hasFiles(event: DragEvent): boolean {
  return Array.from(event.dataTransfer?.types ?? []).includes('Files');
}

export function Workspace({ onSave }: { onSave: () => void }) {
  const [inspectorWidth, setInspectorWidth] = useState(INSPECTOR_DEFAULT_WIDTH);
  const [inspectorCollapsed, setInspectorCollapsed] = useState(false);

  useEffect(() => {
    function handleDragOver(event: DragEvent) {
      if (hasFiles(event)) event.preventDefault();
    }

    async function handleDrop(event: DragEvent) {
      if (!hasFiles(event)) return;
      event.preventDefault();
      const files = Array.from(event.dataTransfer?.files ?? []);
      if (files.length === 0) return;

      await importDroppedFiles(files);
    }

    window.addEventListener('dragover', handleDragOver);
    window.addEventListener('drop', handleDrop);
    return () => {
      window.removeEventListener('dragover', handleDragOver);
      window.removeEventListener('drop', handleDrop);
    };
  }, []);

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-ui-region="workspace">
      <ErrorBoundary region="Toolbar"><TopBar onSave={onSave} /></ErrorBoundary>
      <div className="flex min-h-0 flex-1">
        <div className="flex min-w-0 flex-1 bg-primary">
          <ErrorBoundary region="Preview"><PreviewCanvas /></ErrorBoundary>
        </div>
        {inspectorCollapsed ? (
          <Button.Icon
            label="Show inspector"
            onClick={() => setInspectorCollapsed(false)}
            className="my-2 mr-2 h-fit shrink-0 self-center"
          >
            <ChevronLeft size={16} />
          </Button.Icon>
        ) : (
          <>
            <ResizeHandle orientation="horizontal" variant="panel" label="Resize right panel" value={inspectorWidth} min={180} max={480} reverse onValueChange={setInspectorWidth} />
            <div className="relative shrink-0 border-l border-primary" style={{ width: inspectorWidth }}>
              <Button.Icon
                label="Collapse inspector"
                onClick={() => setInspectorCollapsed(true)}
                className="absolute left-0 top-2 z-10 -translate-x-1/2"
              >
                <ChevronRight size={16} />
              </Button.Icon>
              <ErrorBoundary region="Inspector">
                <Inspector onImportBackground={importBackground} onRelinkBackground={relinkBackground} />
              </ErrorBoundary>
            </div>
          </>
        )}
      </div>
      <ErrorBoundary region="Timeline">
        <Timeline onImportAudio={importAudio} onRelinkAudio={relinkAudio} />
      </ErrorBoundary>
      <AudioElement />
    </div>
  );
}
