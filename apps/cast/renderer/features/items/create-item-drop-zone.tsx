import { Plus } from '@phosphor-icons/react';
import { Button, EmptyState } from '@lumacast/ui';
import type { ItemType } from '@lumacast/composition';

export function CreateItemDropZone({ itemType, onActivate }: { itemType: ItemType; onActivate: () => void }) {
  const label = `Create ${itemType}`;
  return (
    <EmptyState.Root variant="dropzone" className="min-h-48">
      <EmptyState.Action>
        <Button variant="outline" onClick={onActivate} label={label}>
          <Plus />
          {label}
        </Button>
      </EmptyState.Action>
    </EmptyState.Root>
  );
}
