import { useEffect, useMemo, useState } from 'react';
import type { Id } from '@lumacast/kernel';
import type { MediaAsset } from '@lumacast/composition';
import { Button, Modal, ScrollArea } from '@lumacast/ui';
import { type MediaPickerAssetKind } from './media-picker-types';
import { MediaPickerAssetTile } from './media-picker-asset-tile';
import { UploadMediaDialog } from './upload-media-dialog';

export type { MediaPickerAssetKind } from './media-picker-types';

interface MediaPickerDialogProps {
  assets: MediaAsset[];
  kind: MediaPickerAssetKind;
  onConfirm: (selected: MediaAsset[]) => void;
  onClose: () => void;
  /** Resolves with the ids of what was imported. */
  onImportAssets: (files: FileList, kind?: MediaPickerAssetKind) => Promise<Id[] | undefined>;
}

function isAssetAllowed(kind: MediaPickerAssetKind, asset: MediaAsset): boolean {
  if (kind === 'image') return asset.type === 'image';
  return asset.type === 'video';
}

export function MediaPickerDialog({ assets, kind, onConfirm, onClose, onImportAssets }: MediaPickerDialogProps) {
  const [selectedIds, setSelectedIds] = useState<Set<Id>>(new Set());
  const [showUploadDialog, setShowUploadDialog] = useState(false);

  const filteredAssets = useMemo(
    () => assets.filter((asset) => isAssetAllowed(kind, asset)),
    [assets, kind],
  );

  useEffect(() => {
    setSelectedIds(new Set());
  }, [kind]);

  useEffect(() => {
    const availableIds = new Set(filteredAssets.map((asset) => asset.id));
    setSelectedIds((current) => {
      const next = new Set([...current].filter((id) => availableIds.has(id)));
      return next.size === current.size ? current : next;
    });
  }, [filteredAssets]);

  function toggleAsset(id: Id) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function handleConfirm() {
    const selected = filteredAssets.filter((asset) => selectedIds.has(asset.id));
    if (selected.length > 0) onConfirm(selected);
  }

  async function handleImport(files: FileList) {
    const importedIds = await onImportAssets(files, kind);
    if (importedIds) setSelectedIds((current) => new Set([...current, ...importedIds]));
    setShowUploadDialog(false);
  }

  return (
    <Modal
      open
      onClose={onClose}

      size="md"

    ><Modal.Header><Modal.Title>{kind === 'image' ? 'Add Image Element' : 'Add Video Element'}</Modal.Title></Modal.Header>
      {/* A single grid track gives the scroll area a definite height; a flex/block body
          sized by the dialog's max-height leaves `size-full` nothing to resolve against. */}
      <div data-ui-region="media-picker-dialog" className="min-h-0 flex-1 grid grid-rows-[minmax(0,1fr)] overflow-hidden">
        <ScrollArea className="size-full" viewportClassName="p-4 scroll-p-4">
            {filteredAssets.length === 0 ? (
              <p className="m-0 text-center text-body-sm text-tertiary">
                {kind === 'image' && 'No images in the project yet. Upload or import images to add an image element.'}
                {kind === 'video' && 'No videos in the project yet. Upload or import videos to add a video element.'}
              </p>
            ) : (
              <div role="group" aria-label={kind === 'image' ? 'Project images' : 'Project videos'} className="grid grid-cols-[repeat(auto-fill,minmax(108px,1fr))] gap-1">
                {filteredAssets.map((asset) => (
                  <MediaPickerAssetTile
                    key={asset.id}
                    asset={asset}
                    isSelected={selectedIds.has(asset.id)}
                    onToggle={toggleAsset}
                  />
                ))}
              </div>
            )}
        </ScrollArea>
      </div>
      {/* Inside the picker's popup, so Base UI treats the upload dialog as a
          nested dialog: the picker stays put behind it and keeps its focus
          trap ordered instead of two sibling traps fighting over focus. */}
      {showUploadDialog ? (
        <UploadMediaDialog
          kind={kind}
          onClose={() => setShowUploadDialog(false)}
          onImport={handleImport}
        />
      ) : null}
          <Modal.Footer>{(
        <div className="flex w-full items-center justify-between gap-2">
          <span className="text-body-sm text-tertiary">
            {selectedIds.size > 0 ? `${selectedIds.size} selected` : `Select ${kind === 'image' ? 'images' : 'videos'} to add`}
          </span>
          <div className="flex gap-2">
            <Button variant="ghost" onClick={() => setShowUploadDialog(true)}>
              Upload
            </Button>
            <Button variant="ghost" onClick={onClose}>Cancel</Button>
            <Button onClick={handleConfirm} disabled={selectedIds.size === 0}>
              Add{selectedIds.size > 0 ? ` (${selectedIds.size})` : ''}
            </Button>
          </div>
        </div>
      )}</Modal.Footer>
    </Modal>
  );
}
