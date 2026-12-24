import { Suspense } from 'react';
import { useSessionDialog } from '../../contexts/session-dialog-context';
import { lazyAhead } from '../../utils/lazy-ahead';

const LazySessionDialog = lazyAhead(() => import('./session-dialog').then((module) => module.SessionDialog));

/** Mounts the dialog only while it is open. */
export function SessionDialogGate() {
  const { isOpen } = useSessionDialog();
  return isOpen ? <Suspense fallback={null}><LazySessionDialog /></Suspense> : null;
}
