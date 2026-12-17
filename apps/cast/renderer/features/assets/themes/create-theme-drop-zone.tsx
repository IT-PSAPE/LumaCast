import { Button, EmptyState, Plus } from '@lumacast/ui';
import type { ThemeOwnerType } from '@lumacast/composition';

export function CreateThemeDropZone({ themeType, onActivate }: { themeType: ThemeOwnerType; onActivate: () => void }) {
  const label = `Create ${themeType} theme`;
  return (
    <EmptyState.Root variant="dropzone">
      <EmptyState.Action>
        <Button onClick={onActivate} label={label}>
          <Plus />
          {label}
        </Button>
      </EmptyState.Action>
    </EmptyState.Root>
  );
}
