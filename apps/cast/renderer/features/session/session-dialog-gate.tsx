import { lazy, Suspense } from 'react';
import { useSessionDialog } from '../../contexts/session-dialog-context';

const LazySessionDialog = lazy(() => import('./session-dialog').then((module) => ({ default: module.SessionDialog })));

/** Loads the dialog the first time it opens. */
export function SessionDialogGate() {
  const { isOpen } = useSessionDialog();
  return isOpen ? <Suspense fallback={null}><LazySessionDialog /></Suspense> : null;
}
