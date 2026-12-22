import { useMemo } from 'react';
import { create } from 'zustand';

const useOpenState = create<{ isOpen: boolean }>(() => ({ isOpen: false }));

export function openSessionDialog(): void {
  useOpenState.setState({ isOpen: true });
}

export function closeSessionDialog(): void {
  useOpenState.setState({ isOpen: false });
}

interface SessionDialogValue {
  isOpen: boolean;
  open: () => void;
  close: () => void;
}

/** Whether the Session dialog is open. A store, so the status bar and the overlays share it without a provider. */
export function useSessionDialog(): SessionDialogValue {
  const isOpen = useOpenState((state) => state.isOpen);
  return useMemo(() => ({ isOpen, open: openSessionDialog, close: closeSessionDialog }), [isOpen]);
}
