import { formatBytes } from '@lumacast/kernel';
import { Button, Modal, Progress } from '@lumacast/ui';
import { getApi } from '../api';
import { cancelPortableProjectCopy } from './portable-copy-flow';
import { closePortableCopy, useShellUiState } from './shell-ui-state';

export function PortableCopyDialog() {
  const copy = useShellUiState((state) => state.portableCopy);
  const busy = copy !== null && !['success', 'failed'].includes(copy.status);
  const progress = copy?.progress ?? null;
  const value = progress && progress.phase === 'copying' && progress.bytesTotal > 0
    ? (progress.bytesCopied / progress.bytesTotal) * 100
    : null;

  function handleClose(): void {
    if (copy && busy) {
      cancelPortableProjectCopy(copy.jobId);
      return;
    }
    closePortableCopy();
  }

  const title = copy?.status === 'success' ? 'Portable copy created' : copy?.status === 'failed' ? 'Could not collect media' : 'Collect Media';

  return (
    <Modal open={copy !== null} onClose={handleClose}  size="sm"><Modal.Header><Modal.Title>{title}</Modal.Title></Modal.Header>
      <div className="flex flex-col gap-4 p-4">
        {copy?.status === 'choosing' ? (
          <p className="text-body-md text-secondary">Choose where to save the project and its media.</p>
        ) : null}

        {busy ? (
          <div className="flex flex-col gap-2">
            <Progress value={value} label="Portable copy progress" />
            {copy?.status === 'cancelling' ? (
              <span role="status" className="text-label-sm text-secondary">Cancelling and removing the partial copy…</span>
            ) : progress?.phase === 'copying' ? (
              <div role="status" className="flex flex-col gap-1 text-label-sm text-secondary">
                <span>{progress.currentFile ? `Copying ${progress.currentFile}` : 'Finishing media copies…'}</span>
                <span>{`${progress.filesCopied} of ${progress.filesTotal} files · ${formatBytes(progress.bytesCopied)} of ${formatBytes(progress.bytesTotal)}`}</span>
              </div>
            ) : progress?.phase === 'writing-project' ? (
              <span role="status" className="text-label-sm text-secondary">Writing the project file…</span>
            ) : progress?.phase === 'validating' ? (
              <span role="status" className="text-label-sm text-secondary">Checking the project media…</span>
            ) : (
              <span role="status" className="text-label-sm text-secondary">Choose a destination folder…</span>
            )}
            <Button variant="danger" disabled={copy?.status === 'cancelling'} onClick={() => copy && cancelPortableProjectCopy(copy.jobId)}>
              {copy?.status === 'cancelling' ? 'Cancelling…' : 'Cancel'}
            </Button>
          </div>
        ) : null}

        {copy?.status === 'success' && copy.result ? (
          <>
            <p className="text-body-md text-secondary">Move this entire folder to keep the project and its media together.</p>
            <code className="break-all rounded-control bg-secondary p-2 text-label-sm text-primary">{copy.result.folderPath}</code>
            <div className="flex justify-end gap-2">
              <Button variant="ghost" onClick={closePortableCopy}>Done</Button>
              <Button variant="primary" onClick={() => void getApi().revealPath(copy.result!.folderPath)}>Show Folder</Button>
            </div>
          </>
        ) : null}

        {copy?.status === 'failed' ? (
          <>
            <p role="alert" className="text-body-md text-error">{copy.error}</p>
            <div className="flex justify-end"><Button onClick={closePortableCopy}>Close</Button></div>
          </>
        ) : null}
      </div>
    </Modal>
  );
}
