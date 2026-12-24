import { X } from './icons';
import { createContext, useContext, type ReactNode, type RefObject } from 'react';
import { Dialog } from '@base-ui/react/dialog';
import { cn } from './cn';
import { Button } from './button';
import { useOverlayContainer, useOverlayStackEntry } from './overlay';
import { Body as BodyText, Heading } from './text';

export type ModalSize = 'sm' | 'md' | 'lg';
export type ModalPlacement = 'center' | 'top';

const SIZE_CLASS: Record<ModalSize, string | undefined> = {
  sm: 'w-[min(var(--spacing-overlay-sm),95vw)] max-h-[min(var(--spacing-overlay-height-sm),88vh)]', md: undefined,
  lg: 'w-[min(var(--spacing-overlay-lg),95vw)] max-h-[min(var(--spacing-overlay-height-lg),92vh)]',
};
const PLACEMENT_CLASS: Record<ModalPlacement, string | undefined> = {
  center: undefined, top: 'top-[12vh] [transform:translate(-50%,0)]',
};

export interface ModalProps {
  open: boolean;
  onClose: () => void;
  children?: ReactNode;
  closeDisabled?: boolean;
  size?: ModalSize;
  className?: string;
  dismissible?: boolean;
  initialFocus?: RefObject<HTMLElement | null>;
  role?: 'dialog' | 'alertdialog';
  placement?: ModalPlacement;
  /** Runs before the dialog keeps arrow keys, Home and End to itself; `event.preventBaseUIHandler()` lets them through. */
  onKeyDown?: Dialog.Popup.Props['onKeyDown'];
}

interface ModalConfig { dismissible: boolean; closeDisabled: boolean }
const ModalContext = createContext<ModalConfig>({ dismissible: true, closeDisabled: false });

function Header({ children }: { children: ReactNode }) {
  const { dismissible, closeDisabled } = useContext(ModalContext);
  return <div className="modal-heading">
    <div className="flex min-w-0 flex-1 items-center gap-2">{children}</div>
    {dismissible ? <Dialog.Close render={<Button.Icon variant="ghost" size="md" label="Close dialog" disabled={closeDisabled}><X aria-hidden="true" className="size-icon-sm" /></Button.Icon>} /> : null}
  </div>;
}

function Title({ children, className }: { children: ReactNode; className?: string }) {
  return <Dialog.Title render={<Heading.md tone="primary" />} className={cn('modal-title', className)}>{children}</Dialog.Title>;
}

function Description({ children }: { children: ReactNode }) {
  return <Dialog.Description render={<BodyText.md tone="secondary" />} className="modal-description mt-0.5">{children}</Dialog.Description>;
}

function Body({ children, className }: { children?: ReactNode; className?: string }) {
  return <div className={cn('min-h-0 flex-1', className)}>{children}</div>;
}

function Footer({ children, className }: { children?: ReactNode; className?: string }) {
  return <div className={cn('flex flex-none items-center justify-end gap-2 border-t border-primary px-4 py-3', className)}>{children}</div>;
}

function ModalRoot({
  open, onClose, children, closeDisabled = false, size = 'md', className,
  dismissible = true, initialFocus, role = 'dialog', placement = 'center', onKeyDown,
}: ModalProps) {
  const { zIndex, backdropZIndex, isTopmost } = useOverlayStackEntry(open, 'modal');
  const container = useOverlayContainer();
  return <Dialog.Root open={open} onOpenChange={(v, details) => {
    if (v || closeDisabled) return;
    if (!dismissible && (details.reason === 'escape-key' || details.reason === 'outside-press')) return;
    if (details.reason === 'escape-key' && !isTopmost) return;
    onClose();
  }}>
    <Dialog.Portal container={container}>
      <Dialog.Backdrop className="modal-backdrop pointer-events-auto" style={{ zIndex: backdropZIndex }} />
      <Dialog.Popup className={cn('modal pointer-events-auto', SIZE_CLASS[size], PLACEMENT_CLASS[placement], className)}
        style={{ zIndex }} initialFocus={initialFocus} role={role} onKeyDown={onKeyDown}>
        <ModalContext.Provider value={{ dismissible, closeDisabled }}>
          {children}
        </ModalContext.Provider>
      </Dialog.Popup>
    </Dialog.Portal>
  </Dialog.Root>;
}

export const Modal = Object.assign(ModalRoot, { Header, Title, Description, Body, Footer });
