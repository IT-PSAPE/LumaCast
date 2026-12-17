import { useId } from 'react';
import type { Icon } from '@phosphor-icons/react';
import { Label } from '@lumacast/ui';
import type { ThemeMode } from '../../types/ui';
import { ThemePreview } from './theme-preview';

interface ThemeCardProps {
  mode: ThemeMode;
  title: string;
  description: string;
  Icon: Icon;
  /** Radio group this card belongs to. */
  name: string;
  selected: boolean;
  onSelect: (mode: ThemeMode) => void;
}

/** One theme to choose: what it is on the left, what LumaCast looks like in it on the right. */
export function ThemeCard({ mode, title, description, Icon, name, selected, onSelect }: ThemeCardProps) {
  const id = useId();
  return (
    <label className="relative flex cursor-pointer items-center gap-6 rounded-container bg-secondary py-2 pr-2 pl-6 ring-1 ring-inset ring-(--border-color-secondary) transition-colors hover:bg-surface-hover has-checked:ring-2 has-checked:ring-brand has-focus-visible:ring-2 has-focus-visible:ring-focus-ring motion-reduce:transition-none">
      <input type="radio" name={name} value={mode} checked={selected} onChange={() => onSelect(mode)} aria-labelledby={`${id}-title`} aria-describedby={`${id}-description`} className="sr-only" />
      <span className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="flex items-center gap-2">
          <Icon className="size-icon-lg shrink-0 text-secondary" aria-hidden="true" />
          <Label.md id={`${id}-title`} tone="primary" weight="strong">{title}</Label.md>
        </span>
        <Label.md id={`${id}-description`} tone="muted">{description}</Label.md>
      </span>
      <ThemePreview mode={mode} />
    </label>
  );
}
