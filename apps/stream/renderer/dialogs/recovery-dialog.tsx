import { Modal, Button } from '@lumacast/ui';
import type { RecoveryFile } from '../../shared/desktop-api';

export interface RecoveryDialogProps {
  files: RecoveryFile[];
  onRecover: (name: string) => void;
  onDiscard: (name: string) => void;
  onClose: () => void;
}

function describeFile(file: RecoveryFile): string {
  const track = file.name.includes('-video-') ? 'Video' : `Audio ${/-track-(\d)-/.exec(file.name)?.[1] ?? ''}`.trim();
  const megabytes = Math.max(0.1, file.sizeBytes / (1024 * 1024)).toFixed(1);
  return `${track} · ${megabytes} MB · ${new Date(file.modifiedAt).toLocaleString()}`;
}

/** Offered on launch when a recording failed to finalize and left its raw tracks behind. */
export function RecoveryDialog({ files, onRecover, onDiscard, onClose }: RecoveryDialogProps) {
  return (
    <Modal
      open
      title="Unfinished recordings found"
      className="scene-modal"
      onClose={onClose}
      footer={<Button size="sm" onClick={onClose}>Decide later</Button>}
    >
      <div className="stream-form-fields">
        <p>A previous recording could not be completed. Recover a file to save it as a normal recording, or discard it. Discarding permanently deletes the file.</p>
        <ul aria-label="Unfinished recordings" className="grid gap-1.5">
          {files.map((file) => (
            <li key={file.name} className="flex items-center justify-between gap-2">
              <span className="min-w-0 truncate">{describeFile(file)}</span>
              <span className="flex shrink-0 gap-1.5">
                <Button size="xs" aria-label={`Recover ${describeFile(file)}`} onClick={() => onRecover(file.name)}>Recover</Button>
                <Button size="xs" variant="danger" aria-label={`Discard ${describeFile(file)}`} onClick={() => onDiscard(file.name)}>Discard</Button>
              </span>
            </li>
          ))}
        </ul>
      </div>
    </Modal>
  );
}
