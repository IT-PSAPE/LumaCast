import { useCallback } from 'react';
import { useFlux, useStore } from '../state/store';
import { CardDialog } from './CardDialog';
import { ExportDialog } from './ExportDialog';
import { RemovedDialog } from './RemovedDialog';
import { SettingsDialog } from './SettingsDialog';

export function Dialogs() {
  const store = useStore();
  const dialog = useFlux((state) => state.dialog);
  const card = useFlux((state) => state.card);
  const close = useCallback(() => store.set({ dialog: null }), [store]);
  if (dialog === 'export' || dialog === 'export-selected') return <ExportDialog selected={dialog === 'export-selected'} onClose={close} />;
  if (dialog === 'card' && card) return <CardDialog card={card} onClose={close} />;
  if (dialog === 'settings') return <SettingsDialog onClose={close} />;
  return dialog === 'removed' ? <RemovedDialog onClose={close} /> : null;
}
