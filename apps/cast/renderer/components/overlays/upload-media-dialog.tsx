import { FilmStrip, Image as ImageIcon, UploadSimple } from '@phosphor-icons/react';
import { useRef, useState } from 'react';
import type { ChangeEvent, DragEvent } from 'react';
import { Button, EmptyState, Modal } from '@lumacast/ui';
import { FileTrigger } from '../form/file-trigger';
import { typeFromFile } from '../../utils/slides';
import { type MediaPickerAssetKind } from './media-picker-types';

function buildAcceptedFileList(files: Iterable<File>, kind: MediaPickerAssetKind): FileList | null {
  const accepted = Array.from(files).filter((file) => {
    const type = typeFromFile(file);
    return kind === 'image' ? type === 'image' : type === 'video';
  });
  if (accepted.length === 0 || typeof DataTransfer === 'undefined') return null;
  const transfer = new DataTransfer();
  for (const file of accepted) {
    transfer.items.add(file);
  }
  return transfer.files;
}

export function UploadMediaDialog({
  kind,
  onClose,
  onImport,
}: {
  kind: MediaPickerAssetKind;
  onClose: () => void;
  onImport: (files: FileList) => Promise<void>;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [isDragOver, setIsDragOver] = useState(false);
  const [isUploading, setIsUploading] = useState(false);

  async function importAcceptedFiles(files: FileList | null) {
    if (!files || files.length === 0) return;
    setIsUploading(true);
    try {
      await onImport(files);
    } finally {
      setIsUploading(false);
    }
  }

  function handleFileSelect(files: FileList, event: ChangeEvent<HTMLInputElement>) {
    void importAcceptedFiles(buildAcceptedFileList(Array.from(files), kind));
    event.target.value = '';
  }

  function handleDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setIsDragOver(false);
    void importAcceptedFiles(buildAcceptedFileList(Array.from(event.dataTransfer.files), kind));
  }

  function handleDragOver(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
    setIsDragOver(true);
  }

  function handleDragLeave(event: DragEvent<HTMLDivElement>) {
    if (event.currentTarget.contains(event.relatedTarget as Node)) return;
    setIsDragOver(false);
  }

  const noun = kind === 'image' ? 'images' : 'videos';

  return (
    <Modal
      open
      onClose={onClose}

      size="md"
      closeDisabled={isUploading}

    ><Modal.Header><Modal.Title>{`Upload ${kind === 'image' ? 'Images' : 'Videos'}`}</Modal.Title></Modal.Header>
      <div data-ui-region="upload-media-dialog" className="min-h-0 flex-1 overflow-y-auto p-4">
        <FileTrigger.Root
          hidden
          inputRef={inputRef}
          accept={kind === 'image' ? 'image/*' : 'video/*'}
          multiple
          onSelect={handleFileSelect}
        />
        <EmptyState.Root
          variant="dropzone"
          className="h-full"
          onDrop={handleDrop}
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
        >
          <EmptyState.Icon>
            {isUploading && <UploadSimple className="size-icon-md animate-pulse" />}
            {!isUploading && kind === 'image' && <ImageIcon className="size-icon-md" />}
            {!isUploading && kind === 'video' && <FilmStrip className="size-icon-md" />}
          </EmptyState.Icon>
          <EmptyState.Title>
            {isUploading ? `Importing ${noun}…` : isDragOver ? `Release to import ${noun}` : `Drop ${noun} here`}
          </EmptyState.Title>
          <EmptyState.Description>
            {kind === 'image' ? 'PNG, JPG, GIF, WEBP and other image formats' : 'MP4, MOV, WEBM, M4V and other video formats'}
          </EmptyState.Description>
          <EmptyState.Action>
            <Button variant="outline" onClick={() => inputRef.current?.click()} disabled={isUploading}>
              Browse
            </Button>
          </EmptyState.Action>
        </EmptyState.Root>
      </div>
          <Modal.Footer>{(
        <div className="flex w-full items-center justify-between gap-2">
          <span className="text-sm text-tertiary">
            Imported assets will appear in this picker automatically.
          </span>
          <div className="flex gap-2">
            <Button variant="ghost" onClick={onClose} disabled={isUploading}>
              Close
            </Button>
          </div>
        </div>
      )}</Modal.Footer>
    </Modal>
  );
}
