import { useEffect, useState } from 'react';
import { flattenSourceNodes, mapSourceTreeById, type StreamSource } from '@lumacast/stream-model';
import { isSourceTransformableInTree } from '../../source/source-selection';
import { pictureTransform, type SourceSize } from '../../source/source-transform';
import { cropDimensionsForSource, pictureForSource } from './source-stage-geometry';
import type { UseSourcesParams } from './types';
import type { SourceSelection } from './use-source-selection';

/** A source opened on the canvas itself, by double-clicking it: its text to type in, or its picture to crop. */
export type CanvasEdit =
  | { kind: 'text'; source: StreamSource }
  | { kind: 'crop'; source: StreamSource; picture: HTMLImageElement | HTMLVideoElement; pictureSize: SourceSize };

interface OpenEdit {
  kind: CanvasEdit['kind'];
  sourceId: string;
  /** The selection the edit was opened with. Any other selection ends it. */
  selection: string[];
  historyGroup: string;
  originalText: string | undefined;
}

export function useCanvasEdit(params: UseSourcesParams, selection: SourceSelection) {
  const { activeScene, setProjectValue, videoElements, imageElements } = params;
  const { selectedSourceIds, selectedSource, commitSelection } = selection;
  const [open, setOpen] = useState<OpenEdit | null>(null);

  const readEdit = (): CanvasEdit | null => {
    if (!open || open.selection !== selectedSourceIds || !activeScene || !isSourceTransformableInTree(activeScene.sources, open.sourceId)) return null;
    const source = flattenSourceNodes(activeScene.sources).find((candidate) => candidate.id === open.sourceId)!;
    if (open.kind === 'text') return { kind: 'text', source };
    const picture = pictureForSource(source, videoElements.current, imageElements.current);
    const pictureSize = cropDimensionsForSource(source, videoElements.current, imageElements.current);
    return picture && pictureSize
      ? { kind: 'crop', source: { ...source, transform: pictureTransform(source, pictureSize) }, picture, pictureSize } : null;
  };

  const canvasEdit = readEdit();

  // Showing, unlocking or selecting the source again must not open it again.
  const ended = open !== null && canvasEdit === null;
  useEffect(() => { if (ended) setOpen(null); }, [ended]);

  const beginCanvasEdit = (source: StreamSource) => {
    const kind = source.kind === 'text' ? 'text'
      : cropDimensionsForSource(source, videoElements.current, imageElements.current) ? 'crop' : null;
    if (!kind || !activeScene || !isSourceTransformableInTree(activeScene.sources, source.id)) return;
    const ids = [source.id];
    commitSelection(ids, source.id, source.id);
    setOpen({ kind, sourceId: source.id, selection: ids, historyGroup: crypto.randomUUID(), originalText: source.text });
  };

  const setText = (text: string | undefined) => {
    if (!open) return;
    setProjectValue((current) => ({
      ...current,
      scenes: current.scenes.map((scene) => scene.id === activeScene?.id
        ? { ...scene, sources: mapSourceTreeById(scene.sources, open.sourceId, (source) => ({ ...source, text })) } : scene),
    }), { historyGroup: open.historyGroup, historyLabel: 'edit text', historyReverted: text === open.originalText });
  };

  const endCanvasEdit = () => setOpen(null);

  return {
    canvasEdit,
    beginCanvasEdit,
    endCanvasEdit,
    /** Opens the selected source when it holds text or a picture. */
    editSelectedSource: () => { if (selectedSource && selectedSourceIds.length === 1) beginCanvasEdit(selectedSource); },
    editSourceText: setText,
    cancelSourceText: () => {
      setText(open?.originalText);
      endCanvasEdit();
    },
  };
}
