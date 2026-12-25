import { useCallback } from 'react';
import { useFlux, useStore } from '../state/store';
import { AssistantDialog } from './AssistantDialog';
import { ExportDialog } from './ExportDialog';
import { RemovedDialog } from './RemovedDialog';
import { SettingsDialog } from './SettingsDialog';

export function Dialogs() {
  const store = useStore(), dialog = useFlux((state) => state.dialog);
  const close = useCallback(() => store.set({ dialog: null }), [store]);
  if (dialog === 'export' || dialog === 'export-selected') return <ExportDialog selected={dialog === 'export-selected'} onClose={close} />;
  if (dialog === 'assistant') return <AssistantDialog onClose={close} />;
  if (dialog === 'settings') return <SettingsDialog onClose={close} />;
  return dialog === 'removed' ? <RemovedDialog onClose={close} /> : null;
}
