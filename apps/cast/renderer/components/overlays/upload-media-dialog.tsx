import { useRef, useState } from 'react';
import type { ChangeEvent, DragEvent } from 'react';
import { Film, Image as ImageIcon, Upload } from 'lucide-react';
import { cn, Button, Modal } from '@lumacast/ui';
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

  function handleDrop(event: DragEvent<HTMLButtonElement>) {
    event.preventDefault();
    setIsDragOver(false);
    void importAcceptedFiles(buildAcceptedFileList(Array.from(event.dataTransfer.files), kind));
  }

  function handleDragOver(event: DragEvent<HTMLButtonElement>) {
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
    setIsDragOver(true);
  }

  function handleDragLeave(event: DragEvent<HTMLButtonElement>) {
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
      className="max-w-[520px]"

    ><Modal.Header><Modal.Title>{`Upload ${kind === 'image' ? 'Images' : 'Videos'}`}</Modal.Title></Modal.Header>
      <div data-ui-region="upload-media-dialog" className="min-h-0 flex-1 overflow-y-auto p-4">
        <FileTrigger.Root
          hidden
          inputRef={inputRef}
          accept={kind === 'image' ? 'image/*' : 'video/*'}
          multiple
          onSelect={handleFileSelect}
        />
        <button
          type="button"
          onClick={() => inputRef.current?.click()}
          onDrop={handleDrop}
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          disabled={isUploading}
          className={cn(
            'flex h-64 w-full flex-col items-center justify-center gap-3 rounded-container border border-dashed px-6 text-center transition-colors',
            'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring',
            isDragOver ? 'border-brand bg-brand-subtle' : 'border-secondary bg-secondary hover:bg-surface-hover',
            isUploading ? 'cursor-progress opacity-70' : 'cursor-pointer',
          )}
        >
          <div className="rounded-full bg-tertiary p-3 text-tertiary">
            {isUploading && <Upload className="size-5 animate-pulse" />}
            {!isUploading && kind === 'image' && <ImageIcon className="size-5" />}
            {!isUploading && kind === 'video' && <Film className="size-5" />}
          </div>
          <div className="space-y-1">
            <div className="text-sm font-medium text-primary">
              {isUploading ? `Importing ${noun}…` : `Drop ${noun} here or click to browse`}
            </div>
            <div className="text-xs text-tertiary">
              {kind === 'image' ? 'PNG, JPG, GIF, WEBP and other image formats' : 'MP4, MOV, WEBM, M4V and other video formats'}
            </div>
          </div>
        </button>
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
