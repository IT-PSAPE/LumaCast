import type { RemovedBatch } from '@lumacast/photo-model';
import { Body, Button, Label, Modal, Spinner } from '@lumacast/ui';
import { useEffect, useState } from 'react';
import { plural } from '../../shared/text';
import { useSession } from '../state/context';

const when = (time: string) => new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(time));

export function RemovedDialog({ onClose }: { onClose: () => void }) {
  const session = useSession();
  const api = window.lumaflux;
  const [batches, setBatches] = useState<RemovedBatch[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  useEffect(() => {
    void api
      .command('list_removed_photos')
      .then(setBatches)
      .catch((error: unknown) => {
        session.fail('Could not read the list')(error);
        onClose();
      });
  }, [api, session, onClose]);
  async function restore(batch: RemovedBatch) {
    setBusy(batch.id);
    await session.restore(batch.photoIds);
    await api
      .command('list_removed_photos')
      .then(setBatches)
      .catch(() => undefined);
    setBusy(null);
  }
  return (
    <Modal open onClose={onClose} size="sm">
      <Modal.Header>
        <Modal.Title>Recently removed</Modal.Title>
      </Modal.Header>
      <Modal.Body className="overflow-y-auto p-4">
        {batches === null ? (
          <div className="flex h-24 items-center justify-center">
            <Spinner size="md" />
          </div>
        ) : batches.length === 0 ? (
          <Body.md tone="muted">Nothing was removed.</Body.md>
        ) : (
          batches.map((batch) => {
            const more = batch.photoIds.length - batch.names.length;
            return (
              <div key={batch.id} className="flex items-center gap-3 py-2">
                <div className="min-w-0 flex-1">
                  <Label.md className="block truncate">
                    {plural(batch.photoIds.length)}, {when(batch.removedAt)}
                  </Label.md>
                  <Body.sm tone="secondary" className="block truncate">
                    {batch.names.join(', ')}
                    {more > 0 ? ` and ${more.toLocaleString('en')} more` : ''}
                  </Body.sm>
                </div>
                <Button loading={busy === batch.id} disabled={busy !== null} onClick={() => void restore(batch)}>
                  Put back
                </Button>
              </div>
            );
          })
        )}
      </Modal.Body>
    </Modal>
  );
}
