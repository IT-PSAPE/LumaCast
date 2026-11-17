import { useEffect, useRef } from 'react';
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

/** Where focus lands once the dialog is gone: the Record control, since the dialog is about recordings. */
function focusRecordControl(stillMounted: () => boolean): void {
  requestAnimationFrame(() => requestAnimationFrame(() => {
    if (stillMounted()) return;
    document.querySelector<HTMLElement>('[data-control="record"]')?.focus();
  }));
}

/** Offered on launch when a recording failed to finalize and left its raw tracks behind. */
export function RecoveryDialog({ files, onRecover, onDiscard, onClose }: RecoveryDialogProps) {
  const bodyRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  // Escape means "Decide later" wherever focus is, including BODY after a row's button was removed.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      event.preventDefault();
      onCloseRef.current();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // Whichever way the dialog ends (Decide later, Esc, or the last file handled), hand focus to Record.
  // The mounted flag keeps React StrictMode's simulated unmount/remount from moving focus behind the open dialog.
  const mountedRef = useRef(false);
  useEffect(() => {
    mountedRef.current = true;
    const stillMounted = () => mountedRef.current;
    return () => {
      mountedRef.current = false;
      focusRecordControl(stillMounted);
    };
  }, []);

  // Recovering or discarding a file removes the focused row's buttons; keep focus inside the dialog.
  const previousCount = useRef(files.length);
  useEffect(() => {
    const decreased = files.length < previousCount.current;
    previousCount.current = files.length;
    if (!decreased || (document.activeElement && document.activeElement !== document.body)) return;
    const dialog = bodyRef.current?.closest<HTMLElement>('[role="dialog"]');
    dialog?.querySelector<HTMLElement>('ul button, [data-decide-later]')?.focus();
  }, [files.length]);

  return (
    <Modal
      open

      className="scene-modal"
      onClose={onClose}

    ><Modal.Header><Modal.Title>Unfinished recordings found</Modal.Title></Modal.Header>
      <div ref={bodyRef} className="stream-form-fields">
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
          <Modal.Footer>{<Button size="sm" data-decide-later onClick={onClose}>Decide later</Button>}</Modal.Footer>
    </Modal>
  );
}
