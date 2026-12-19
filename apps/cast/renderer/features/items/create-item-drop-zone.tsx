import { Button, EmptyState, Plus } from '@lumacast/ui';
import type { ItemType } from '@lumacast/composition';

export function CreateItemDropZone({ itemType, onActivate }: { itemType: ItemType; onActivate: () => void }) {
  const label = `Create ${itemType}`;
  return (
    <EmptyState.Root variant="dropzone" className="min-h-48">
      <EmptyState.Action>
        <Button onClick={onActivate} label={label}>
          <Plus />
          {label}
        </Button>
      </EmptyState.Action>
    </EmptyState.Root>
  );
}
