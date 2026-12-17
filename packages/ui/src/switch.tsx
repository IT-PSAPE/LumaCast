import { Switch as BaseSwitch } from '@base-ui/react/switch';
import { cn } from './cn';
import { useFieldContext } from './field';

export interface SwitchProps {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  /** Accessible name for a switch rendered outside a Field. */
  'aria-label'?: string;
  disabled?: boolean;
  className?: string;
}

export function Switch({ checked, onCheckedChange, disabled, className, 'aria-label': ariaLabel }: SwitchProps) {
  const field = useFieldContext();
  return (
    <BaseSwitch.Root
      id={field?.id}
      checked={checked}
      onCheckedChange={onCheckedChange}
      disabled={disabled ?? field?.disabled}
      aria-label={ariaLabel}
      aria-labelledby={!ariaLabel ? field?.labelledBy : undefined}
      aria-describedby={field?.describedBy}
      aria-invalid={field?.invalid || undefined}
      render={<button type="button" />}
      nativeButton
      className={cn(
        'relative inline-flex h-switch-track-height w-switch-track-width shrink-0 cursor-pointer items-center rounded-control border border-transparent bg-tertiary transition-colors data-[checked]:bg-brand data-disabled:cursor-not-allowed data-disabled:opacity-50 motion-reduce:transition-none',
        'forced-colors:forced-color-adjust-none forced-colors:border-[ButtonText] forced-colors:bg-[Canvas] forced-colors:data-[checked]:bg-[Canvas] forced-colors:data-disabled:border-[GrayText] forced-colors:data-disabled:opacity-100',
        className,
      )}
    >
      {/* The same 2px on every side: the track's 1px border and a 1px gap. */}
      <BaseSwitch.Thumb className="block size-switch-thumb translate-x-px rounded-hairline bg-primary transition-transform data-[checked]:translate-x-[calc(var(--spacing-switch-track-width)-var(--spacing-switch-thumb)-3px)] motion-reduce:transition-none forced-colors:bg-[ButtonText] forced-colors:data-[checked]:bg-[Highlight] forced-colors:data-disabled:bg-[GrayText] forced-colors:data-[checked]:data-disabled:bg-[GrayText]" />
    </BaseSwitch.Root>
  );
}
