import { DotsThree } from '@phosphor-icons/react';
import type { Id } from '@lumacast/kernel';
import { Button, DropdownMenu, useConfirm } from '@lumacast/ui';
import { useAgentChat } from './agent-chat-context';

export function HeaderMenu({ threadId, title, onRequestRename }: { threadId: Id; title: string; onRequestRename: () => void }) {
  const { actions } = useAgentChat();
  const confirm = useConfirm();

  async function handleDelete() {
    const confirmed = await confirm({ title: `Delete "${title}"?`, confirmLabel: 'Delete', tone: 'danger' });
    if (!confirmed) return;
    await actions.deleteThread(threadId);
  }

  return (
    <DropdownMenu
      align="end"
      trigger={(
        <Button.Icon label="Thread options" variant="ghost">
          <DotsThree />
        </Button.Icon>
      )}
      entries={[
        { id: 'rename', label: 'Rename', onSelect: onRequestRename },
        { id: 'delete', label: 'Delete', onSelect: () => void handleDelete() },
      ]}
    />
  );
}
