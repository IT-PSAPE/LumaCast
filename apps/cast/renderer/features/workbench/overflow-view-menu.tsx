import { DotsThree, SquaresFour } from '@phosphor-icons/react';
import type { WorkbenchMode } from '../../types/ui';
import { Button, DropdownMenu } from '@lumacast/ui';

const mainViews = [['show', 'Show'], ['stream', 'Stream'], ['item-editor', 'Edit']] as const;
const extraViews = [['theme-editor', 'Themes'], ['overlay-editor', 'Overlay'], ['stage-editor', 'Stage'], ['macro-editor', 'Macros']] as const;

export function OverflowViewMenu({ value, onSelect, compact = false, className }: { value: WorkbenchMode; onSelect: (mode: WorkbenchMode) => void; compact?: boolean; className?: string }) {
  const isActive = extraViews.some(([id]) => id === value);
  const views = compact ? [...mainViews, ...extraViews] : extraViews;

  return (
    <DropdownMenu
      align={compact ? 'start' : 'end'}
      trigger={(
        <Button.Icon variant="ghost" size="sm" label={compact ? 'Application views' : 'More views'}
          pressed={compact ? undefined : isActive} className={className} data-shortcuts-scope="ignore">
          {compact ? <SquaresFour aria-hidden="true" /> : <DotsThree aria-hidden="true" />}
        </Button.Icon>
      )}
      entries={views.map(([id, label]) => ({ id, label, onSelect: () => onSelect(id), checked: compact ? value === id : undefined }))}
    />
  );
}
