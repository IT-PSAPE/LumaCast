import type { ItemRef } from '@lumacast/composition';
import { useNavigationActions } from '../../contexts/navigation-context';
import { useConfirm } from '@lumacast/ui';

export function useDeleteItem(itemRef: ItemRef, title: string) {
  const { deleteItem } = useNavigationActions();
  const confirm = useConfirm();

  return async function handleDelete() {
    const ok = await confirm({
      title: `Delete "${title}"?`,
      description: 'This permanently removes the item and all its slides. This action cannot be undone.',
      confirmLabel: 'Delete',
      tone: 'danger',
    });
    // mutatePatch has already said why, so absorb the rethrow here.
    if (ok) await deleteItem(itemRef).catch(() => undefined);
  };
}
