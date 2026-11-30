import { Plus } from '@phosphor-icons/react';
import { Button, EmptyState } from '@lumacast/ui';
import type { ThemeOwnerType } from '@lumacast/composition';

export function CreateThemeDropZone({ themeType, onActivate }: { themeType: ThemeOwnerType; onActivate: () => void }) {
  const label = `Create ${themeType} theme`;
  return (
    <EmptyState.Root variant="dropzone">
      <EmptyState.Action>
        <Button variant="outline" onClick={onActivate} label={label}>
          <Plus />
          {label}
        </Button>
      </EmptyState.Action>
    </EmptyState.Root>
  );
}
