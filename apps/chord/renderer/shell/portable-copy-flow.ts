import { createId } from '@lumacast/kernel';
import type { ProjectDocument } from '../../shared/project';
import { getApi } from '../api';
import { useShellUiState } from './shell-ui-state';

function errorMessage(error: unknown): string {
  return error instanceof Error && error.message ? error.message : 'Could not create the portable project copy.';
}

function isCancelled(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError';
}

/** Copies an immutable document snapshot without changing the open project. */
export function startPortableProjectCopy(document: ProjectDocument): void {
  if (useShellUiState.getState().portableCopy) return;
  const api = getApi();
  const jobId = createId();
  useShellUiState.setState({ portableCopy: {
    jobId,
    status: 'choosing',
    progress: null,
    result: null,
    error: null,
  } });

  const unsubscribe = api.onPortableCopyProgress((progress) => {
    const current = useShellUiState.getState().portableCopy;
    if (!current || current.jobId !== progress.jobId || current.status === 'cancelling') return;
    useShellUiState.setState({ portableCopy: { ...current, status: progress.phase, progress } });
  });

  void api.createPortableCopy(jobId, document).then((result) => {
    if (!result) {
      useShellUiState.setState({ portableCopy: null });
      return;
    }
    const current = useShellUiState.getState().portableCopy;
    if (current?.jobId === jobId) useShellUiState.setState({ portableCopy: { ...current, status: 'success', result } });
  }).catch((error: unknown) => {
    const current = useShellUiState.getState().portableCopy;
    if (!current || current.jobId !== jobId) return;
    if (isCancelled(error)) {
      useShellUiState.setState({ portableCopy: null });
      return;
    }
    useShellUiState.setState({ portableCopy: { ...current, status: 'failed', error: errorMessage(error) } });
  }).finally(unsubscribe);
}

export function cancelPortableProjectCopy(jobId: string): void {
  const current = useShellUiState.getState().portableCopy;
  if (!current || current.jobId !== jobId || ['success', 'failed', 'cancelling'].includes(current.status)) return;
  useShellUiState.setState({ portableCopy: { ...current, status: 'cancelling' } });
  void getApi().cancelPortableCopy(jobId).catch((error: unknown) => {
    const latest = useShellUiState.getState().portableCopy;
    if (latest?.jobId === jobId) useShellUiState.setState({
      portableCopy: { ...latest, status: 'failed', error: errorMessage(error) },
    });
  });
}
