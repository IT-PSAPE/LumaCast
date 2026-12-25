import { Button, Field, Modal } from '@lumacast/ui';
import { useRef, useState } from 'react';
import { plural } from '../../shared/text';
import { useSession } from '../state/context';
import type { CardSource } from '../state/card';
import { folderProblem } from '../state/problem';
import { CopyFolder } from './CopyFolder';

/** Asks before photos are copied from a memory card. */
export function CardDialog({ card, onClose }: { card: CardSource; onClose: () => void }) {
  const session = useSession();
  const [folder, setFolder] = useState(card.folder);
  const [error, setError] = useState<string | null>(null);
  const start = useRef<HTMLButtonElement>(null);
  function change(next: string) {
    setFolder(next);
    setError(null);
    // Enter goes on with the import, not back to the folder.
    start.current?.focus();
  }
  return (
    <Modal open onClose={onClose} size="sm" initialFocus={start}>
      <Modal.Header>
        <Modal.Title>Import from card</Modal.Title>
      </Modal.Header>
      <Modal.Body className="flex flex-col gap-3 p-4">
        <p className="text-body-md text-secondary">{plural(card.photos)} will be copied to</p>
        <CopyFolder folder={folder} onChange={change} />
        {error ? (
          <Field invalid>
            <Field.Error>{error}</Field.Error>
          </Field>
        ) : null}
      </Modal.Body>
      <Modal.Footer>
        <Button onClick={onClose}>Cancel</Button>
        <Button
          ref={start}
          variant="primary"
          onClick={() =>
            void session.importCard(card, folder).catch((problem) => setError(folderProblem(problem) ?? 'Choose another folder.'))
          }
        >
          Import
        </Button>
      </Modal.Footer>
    </Modal>
  );
}
