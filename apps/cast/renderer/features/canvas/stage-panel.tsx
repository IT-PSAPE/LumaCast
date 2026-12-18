import { FilmStrip, Image, Square } from '@phosphor-icons/react';
import { useCallback } from 'react';
import { useStagePanelController } from '@lumacast/canvas';
import { Label, Toolbar, EmptyState, TextT } from '@lumacast/ui';
import { MediaPickerDialog } from '../../components/overlays/media-picker-dialog';
import { useElements } from '../../contexts/canvas/canvas-context';
import { useActiveEditorSource } from '../../contexts/canvas/use-active-editor-source';
import { useProjectContent } from '../../contexts/use-project-content';
import { StageViewport } from './stage-viewport';

function formatMetric(value: number | null): string {
  if (value === null) return '--';
  return `${Math.round(value)}`;
}

export function StagePanel() {
  const activeEditorSource = useActiveEditorSource();
  const { selectedElement, elementDraft, createFromMedia, importMedia, createText, createShape } = useElements();
  const { mediaAssets } = useProjectContent();
  const importPickerMedia = useCallback((files: FileList, kind?: 'image' | 'video') => (
    importMedia(files, kind, { rejectOnNoImports: true })
  ), [importMedia]);
  const { actions, state } = useStagePanelController({
    activeEditorSource, selectedElement, elementDraft, createFromMedia, importMedia: importPickerMedia, mediaAssets,
  });
  const { x, y, width, height } = state.selectionMetrics;

  return (
    <section
      data-ui-region="stage-panel"
      className="grid h-full min-h-0 grid-rows-[1fr_auto] overflow-hidden bg-primary"
    >
      <div className="relative min-h-0 overflow-hidden p-2">
        {state.hasCanvasSource ? (
          <>
            <StageViewport />
            <div className="pointer-events-none absolute inset-x-0 top-4 flex justify-center">
              <Toolbar label="Canvas creation" variant="floating" className="pointer-events-auto">
                {activeEditorSource.createCapabilities.text ? (
                  <Toolbar.Button icon label="Add text" variant="ghost" onClick={createText}>
                    <TextT />
                  </Toolbar.Button>
                ) : null}
                {activeEditorSource.createCapabilities.shape ? (
                  <Toolbar.Button icon label="Add shape" variant="ghost" onClick={createShape}>
                    <Square />
                  </Toolbar.Button>
                ) : null}
                {activeEditorSource.createCapabilities.image ? (
                  <Toolbar.Button icon label="Add image" variant="ghost" onClick={() => actions.openAssetPicker('image')}>
                    <Image />
                  </Toolbar.Button>
                ) : null}
                {activeEditorSource.createCapabilities.video ? (
                  <Toolbar.Button icon label="Add video" variant="ghost" onClick={() => actions.openAssetPicker('video')}>
                    <FilmStrip />
                  </Toolbar.Button>
                ) : null}
              </Toolbar>
            </div>
            {state.pickerKind ? (
              <MediaPickerDialog
                assets={state.mediaAssets}
                kind={state.pickerKind}
                onConfirm={actions.confirmMedia}
                onClose={actions.closeAssetPicker}
                onImportAssets={actions.importAssets}
              />
            ) : null}
          </>
        ) : (
          <EmptyState.Root fill>
            <EmptyState.Title>{state.emptyStateLabel}</EmptyState.Title>
          </EmptyState.Root>
        )}
      </div>

      <footer className="flex items-center gap-4 border-t border-primary bg-surface-floating px-3 py-1 text-body-sm text-secondary">
        <Label.sm tone="muted">Selection</Label.sm>
        <span>X: {formatMetric(x)}</span>
        <span>Y: {formatMetric(y)}</span>
        <span>W: {formatMetric(width)}</span>
        <span>H: {formatMetric(height)}</span>
      </footer>
    </section>
  );
}
