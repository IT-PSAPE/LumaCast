import { Button, EmptyState } from '@lumacast/ui';
import { Images } from '@phosphor-icons/react';
import { useSession } from '../state/context';

export function EmptyScreen() {
  const session = useSession();
  // Its words make room for the drop message, which comes in the same place.
  return (
    <main className="flex min-h-0 flex-1 p-6 group-has-data-drop-message/window:opacity-0">
      <EmptyState.Root variant="dropzone">
        <EmptyState.Icon>
          <Images className="size-10" />
        </EmptyState.Icon>
        <EmptyState.Title>Drop photos or a folder here</EmptyState.Title>
        <EmptyState.Action>
          <Button variant="primary" onClick={() => void session.chooseImport(true)}>
            Import folder
          </Button>
          <Button onClick={() => void session.chooseImport(false)}>Import photos</Button>
        </EmptyState.Action>
      </EmptyState.Root>
    </main>
  );
}
