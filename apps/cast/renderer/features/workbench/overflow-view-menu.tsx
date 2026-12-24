import { SquaresFour } from '@phosphor-icons/react';
import type { WorkbenchMode } from '../../types/ui';
import { Button, DropdownMenu, DotsThree } from '@lumacast/ui';
import { EXTRA_MODES, MAIN_MODES } from './workbench-modes';

export function OverflowViewMenu({ value, onSelect, compact = false, className }: { value: WorkbenchMode; onSelect: (mode: WorkbenchMode) => void; compact?: boolean; className?: string }) {
  const isActive = EXTRA_MODES.some((mode) => mode.id === value);
  const modes = compact ? [...MAIN_MODES, ...EXTRA_MODES] : EXTRA_MODES;

  return (
    <DropdownMenu
      align={compact ? 'start' : 'end'}
      trigger={(
        <Button.Icon variant={compact ? 'ghost' : 'default'} size="md" label={compact ? 'Application views' : 'More views'}
          pressed={compact ? undefined : isActive} className={className} data-shortcuts-scope="ignore">
          {compact ? <SquaresFour aria-hidden="true" /> : <DotsThree aria-hidden="true" />}
        </Button.Icon>
      )}
      entries={modes.map(({ id, label, Icon }) => ({ id, label, icon: <Icon aria-hidden="true" />, onSelect: () => onSelect(id), checked: compact ? value === id : undefined }))}
    />
  );
}
