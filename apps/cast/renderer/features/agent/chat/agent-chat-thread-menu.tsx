import { PencilSimple, Trash } from '@phosphor-icons/react';
import type { Id } from '@lumacast/kernel';
import { Button, DropdownMenu, DotsThree } from '@lumacast/ui';
import { useAgentChat } from './agent-chat-context';

/** Rename and delete, for a chat's header and its row in the list. Deleting asks nothing: it can be undone. */
export function ThreadMenu({ threadId, title, onRequestRename }: { threadId: Id; title: string; onRequestRename: () => void }) {
  const { actions } = useAgentChat();
  return (
    <DropdownMenu
      align="end"
      trigger={<Button.Icon label={`More for ${title}`} size="sm"><DotsThree /></Button.Icon>}
      entries={[
        { id: 'rename', label: 'Rename', icon: <PencilSimple />, onSelect: onRequestRename },
        { id: 'delete', label: 'Delete', icon: <Trash />, danger: true, onSelect: () => void actions.deleteThread(threadId) },
      ]}
    />
  );
}
