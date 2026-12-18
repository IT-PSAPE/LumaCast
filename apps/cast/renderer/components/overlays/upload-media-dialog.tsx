import { FilmStrip, Image as ImageIcon } from '@phosphor-icons/react';
import { useRef, useState } from 'react';
import type { ChangeEvent, DragEvent } from 'react';
import { Button, EmptyState, Modal, UploadSimple } from '@lumacast/ui';
import { FileTrigger } from '../form/file-trigger';
import { filterMediaFiles } from '../../utils/slides';
import { mediaFileAccept } from '../../../shared/media-file-kinds';
import { type MediaPickerAssetKind } from './media-picker-types';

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
  const uploadInProgressRef = useRef(false);
  const [isDragOver, setIsDragOver] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  const [selectionError, setSelectionError] = useState<string | null>(null);

  async function importAcceptedFiles(files: FileList) {
    if (uploadInProgressRef.current || files.length === 0) return;
    if (filterMediaFiles(files, kind).length === 0) {
      setSelectionError(`Select a supported ${kind} file.`);
      return;
    }
    uploadInProgressRef.current = true;
    setSelectionError(null);
    setIsUploading(true);
    try {
      // The importer reports skipped files and checks container tracks in main.
      await onImport(files);
    } catch (error) {
      setSelectionError(error instanceof Error ? error.message : 'Could not import the selected files.');
    } finally {
      uploadInProgressRef.current = false;
      setIsUploading(false);
    }
  }

  function handleFileSelect(files: FileList, event: ChangeEvent<HTMLInputElement>) {
    void importAcceptedFiles(files);
    event.target.value = '';
  }

  function handleDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setIsDragOver(false);
    void importAcceptedFiles(event.dataTransfer.files);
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
          accept={mediaFileAccept(kind)}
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
            {isUploading && <UploadSimple className="size-icon-lg animate-pulse" />}
            {!isUploading && kind === 'image' && <ImageIcon className="size-icon-lg" />}
            {!isUploading && kind === 'video' && <FilmStrip className="size-icon-lg" />}
          </EmptyState.Icon>
          <EmptyState.Title>
            {isUploading ? `Importing ${noun}…` : isDragOver ? `Release to import ${noun}` : `Drop ${noun} here`}
          </EmptyState.Title>
          <EmptyState.Description>
            {kind === 'image' ? 'PNG, JPG, GIF, WEBP and other image formats' : 'MP4, MOV, WEBM, M4V and other video formats'}
          </EmptyState.Description>
          <EmptyState.Action>
            <Button onClick={() => inputRef.current?.click()} disabled={isUploading}>
              Browse
            </Button>
          </EmptyState.Action>
        </EmptyState.Root>
        {selectionError && <p role="alert" className="mt-2 text-body-sm text-tertiary">{selectionError}</p>}
      </div>
          <Modal.Footer>{(
        <div className="flex w-full items-center justify-between gap-2">
          <span className="text-body-sm text-tertiary">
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
