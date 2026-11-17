import { createContext, useCallback, useContext, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { Button } from './button';
import { Modal } from './modal';
import { Paragraph } from './text';

export interface ConfirmOptions {
  title: string;
  description?: string;
  /** Optional explanatory content rendered in the dialog body. */
  details?: ReactNode;
  /** Optional work owned by the dialog. Failures keep it open and show an inline error. */
  onConfirm?: () => void | Promise<void>;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: 'default' | 'danger';
}

type ConfirmFn = (options: ConfirmOptions) => Promise<boolean>;
interface PendingConfirm { options: ConfirmOptions; resolve: (confirmed: boolean) => void }
const ConfirmContext = createContext<ConfirmFn | null>(null);

/** Presents one alert dialog at a time; additional requests queue in FIFO order. */
export function ConfirmProvider({ children }: { children: ReactNode }): ReactElement {
  const [current, setCurrent] = useState<PendingConfirm | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const queue = useRef<PendingConfirm[]>([]);

  const confirm = useCallback<ConfirmFn>((options) => new Promise<boolean>((resolve) => {
    const entry = { options, resolve };
    setCurrent((active) => {
      if (active) { queue.current.push(entry); return active; }
      return entry;
    });
  }), []);

  function settle(confirmed: boolean) {
    if (!current || pending) return;
    current.resolve(confirmed);
    setError(null);
    setCurrent(queue.current.shift() ?? null);
  }

  async function accept() {
    if (!current || pending) return;
    const callback = current.options.onConfirm;
    if (!callback) { settle(true); return; }
    setError(null);
    setPending(true);
    try {
      await callback();
      current.resolve(true);
      setCurrent(queue.current.shift() ?? null);
    } catch {
      setError('Could not complete this action. Try again.');
    } finally {
      setPending(false);
    }
  }

  const options = current?.options;
  return <ConfirmContext.Provider value={confirm}>
    {children}
    <Modal open={current !== null} onClose={() => settle(false)} closeDisabled={pending} size="sm" role="alertdialog">
      <Modal.Header>
        <div className="min-w-0">
          <Modal.Title>{options?.title ?? ''}</Modal.Title>
          {options?.description ? <Modal.Description>{options.description}</Modal.Description> : null}
        </div>
      </Modal.Header>
      {options?.details != null ? <Modal.Body className="overflow-auto px-4 py-3">{options.details}</Modal.Body> : null}
      {error ? <Paragraph.sm tone="error" role="alert" className="px-4 py-2">{error}</Paragraph.sm> : null}
      <Modal.Footer>
        <Button variant="ghost" disabled={pending} onClick={() => settle(false)}>{options?.cancelLabel ?? 'Cancel'}</Button>
        <Button variant={options?.tone === 'danger' ? 'danger' : 'primary'} loading={pending} onClick={() => void accept()}>
          {options?.confirmLabel ?? 'Confirm'}
        </Button>
      </Modal.Footer>
    </Modal>
  </ConfirmContext.Provider>;
}

export function useConfirm(): ConfirmFn {
  const confirm = useContext(ConfirmContext);
  if (!confirm) throw new Error('useConfirm must be used within a ConfirmProvider');
  return confirm;
}
