import { useMemo } from 'react';
import { create } from 'zustand';

const useOpenState = create<{ isOpen: boolean }>(() => ({ isOpen: false }));

export function openSessionPopover(): void {
  useOpenState.setState({ isOpen: true });
}

export function closeSessionPopover(): void {
  useOpenState.setState({ isOpen: false });
}

interface SessionPopoverValue {
  isOpen: boolean;
  open: () => void;
  close: () => void;
}

/** Whether the Session pop-over is open. A store, so the title bar and the notices share it without a provider. */
export function useSessionPopover(): SessionPopoverValue {
  const isOpen = useOpenState((state) => state.isOpen);
  return useMemo(() => ({ isOpen, open: openSessionPopover, close: closeSessionPopover }), [isOpen]);
}
