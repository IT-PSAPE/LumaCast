import { createContext, useContext, type ReactNode, type RefObject } from 'react';
import { Dialog } from '@base-ui/react/dialog';
import { cn } from './cn';
import { Button } from './button';
import { useOverlayContainer, useOverlayStackEntry } from './overlay';
import { Paragraph, Title as TypographyTitle } from './text';

export type ModalSize = 'sm' | 'md' | 'lg' | 'full';
export type ModalPlacement = 'center' | 'top';

const SIZE_CLASS: Record<ModalSize, string | undefined> = {
  sm: 'w-[min(440px,95vw)] max-h-[min(520px,88vh)]', md: undefined,
  lg: 'w-[min(1100px,95vw)] max-h-[min(780px,92vh)]', full: 'w-[95vw] h-[92vh] max-h-[92vh]',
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
}

interface ModalConfig { dismissible: boolean; closeDisabled: boolean }
const ModalContext = createContext<ModalConfig>({ dismissible: true, closeDisabled: false });

function CloseIcon() {
  return <svg viewBox="0 0 16 16" className="size-4" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true"><path d="m4 4 8 8M12 4l-8 8" /></svg>;
}

function Header({ children }: { children: ReactNode }) {
  const { dismissible, closeDisabled } = useContext(ModalContext);
  return <div className="modal-heading">
    <div className="flex min-w-0 flex-1 items-center gap-2">{children}</div>
    {dismissible ? <Dialog.Close render={<Button.Icon variant="ghost" size="sm" label="Close dialog" disabled={closeDisabled}><CloseIcon /></Button.Icon>} /> : null}
  </div>;
}

function Title({ children, className }: { children: ReactNode; className?: string }) {
  return <Dialog.Title render={<TypographyTitle.h5 tone="primary" />} className={cn('modal-title', className)}>{children}</Dialog.Title>;
}

function Description({ children }: { children: ReactNode }) {
  return <Dialog.Description render={<Paragraph.sm tone="secondary" />} className="modal-description mt-0.5">{children}</Dialog.Description>;
}

function Body({ children, className }: { children?: ReactNode; className?: string }) {
  return <div className={cn('min-h-0 flex-1', className)}>{children}</div>;
}

function Footer({ children, className }: { children?: ReactNode; className?: string }) {
  return <div className={cn('flex flex-none items-center justify-end gap-2 border-t border-primary px-4 py-3', className)}>{children}</div>;
}

function ModalRoot({
  open, onClose, children, closeDisabled = false, size = 'md', className,
  dismissible = true, initialFocus, role = 'dialog', placement = 'center',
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
        style={{ zIndex }} initialFocus={initialFocus} role={role}>
        <ModalContext.Provider value={{ dismissible, closeDisabled }}>
          {children}
        </ModalContext.Provider>
      </Dialog.Popup>
    </Dialog.Portal>
  </Dialog.Root>;
}

export const Modal = Object.assign(ModalRoot, { Header, Title, Description, Body, Footer });
