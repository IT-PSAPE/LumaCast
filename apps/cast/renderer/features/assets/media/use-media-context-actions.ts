import type { MediaAsset } from '@lumacast/composition';
import { useElementActions } from '../../../contexts/canvas/canvas-context';
import { useCast } from '../../../contexts/app-context';
import { castMediaSrc } from '../../../utils/slides';
import { useConfirm } from '@lumacast/ui';
import { castApi } from '@renderer/runtime/cast-gateway';

export function useMediaContextActions(asset: MediaAsset) {
  const { deleteMedia } = useElementActions();
  const { mutatePatch, setStatusText } = useCast();
  const confirm = useConfirm();

  // All callers invoke these via `void …().catch(() => undefined)`: the
  // repo methods reject when the asset no longer exists (#214), and
  // mutatePatch has already reported the failure (#221), so the rethrow
  // is absorbed at the call site.
  async function handleReplaceSource() {
    let filePath: string | null;
    try {
      filePath = await castApi.chooseImportReplacementMediaPath(asset.type);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setStatusText(`Could not choose a replacement source: ${message}`);
      return;
    }
    if (!filePath) return;
    // Import capability, not a renderable URL: main persists it and returns the
    // managed media id the bin actually renders (issue #159).
    const nextSrc = castMediaSrc(filePath);
    await mutatePatch(() => castApi.updateMediaAssetSrc(asset.id, nextSrc));
    setStatusText(`Replaced source for ${asset.name}`);
  }

  // deleteMedia → deleteMediaAsset rejects when the asset no longer exists
  // (#214); mutatePatch has already reported the failure (#221), so the
  // rethrow is absorbed at the call site.
  async function handleDelete() {
    const ok = await confirm({
      title: `Delete "${asset.name}"?`,
      description: 'Slides and elements that reference this media will lose their source.',
      confirmLabel: 'Delete',
      tone: 'danger',
    });
    if (!ok) return;
    await deleteMedia(asset.id);
    setStatusText(`Deleted ${asset.name}`);
  }

  return { handleReplaceSource, handleDelete };
}
