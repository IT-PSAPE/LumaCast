import { Banner, Modal, Button } from '@lumacast/ui';
import type { ZoomAccount } from '@lumacast/stream-model';

const DIALOG = 'flex min-w-0 flex-col gap-3 p-3';
const DIALOG_FOOTER = 'mt-1 flex justify-end gap-2 border-t border-secondary pt-2';

export function ZoomSettingsDialog({ open, account, busy, readOnly = false, error, onConnect, onDisconnect, onClose }: {
  open: boolean; account: ZoomAccount | null; busy: boolean; readOnly?: boolean; error: string; onConnect(): void; onDisconnect(): void; onClose(): void;
}) {
  return <Modal open={open} onClose={onClose} closeDisabled={busy} size="sm" ><Modal.Header><Modal.Title>Zoom settings</Modal.Title></Modal.Header>
    <div className={DIALOG}>
      <section className="flex min-w-0 items-center justify-between gap-2" aria-label="Zoom account">
        <div className="flex min-w-0 flex-col gap-0.5"><strong className="text-label-sm truncate font-semibold text-primary">{account?.displayName ?? 'Not connected'}</strong>{account?.email && <span className="truncate text-body-sm text-tertiary">{account.email}</span>}</div>
        {account ? <Button variant="default" disabled={busy || readOnly} onClick={onDisconnect}>{busy ? 'Disconnecting…' : 'Disconnect'}</Button> : <Button variant="default" disabled={busy || readOnly} onClick={onConnect}>{busy ? 'Connecting…' : 'Connect Zoom'}</Button>}
      </section>
      {error && <Banner tone="error" size="sm">{error}</Banner>}
      <div className={DIALOG_FOOTER}><Button variant="default" disabled={busy} onClick={onClose}>Done</Button></div>
    </div>
  </Modal>;
}
