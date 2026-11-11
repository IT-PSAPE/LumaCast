import { Switch as BaseSwitch } from '@base-ui/react/switch';
import type { ReactNode } from 'react';
import { cn } from './cn';

export interface SwitchProps {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  /** Accessible name. With `inlineLabel` it overrides the visible text as the spoken name (keep the visible text contained in it, e.g. "Audio sync" for a short "Sync"). */
  label?: string;
  disabled?: boolean;
  className?: string;
  /** Render the control as a real `<button type="button" role="switch">` instead of Base UI's default span. */
  native?: boolean;
  /** Visible label shown beside the switch; clicking it toggles. Names the switch unless `label` is also given. */
  inlineLabel?: ReactNode;
}

export function Switch({ checked, onCheckedChange, label, disabled, className, native = false, inlineLabel }: SwitchProps) {
  const control = (
    <BaseSwitch.Root
      checked={checked}
      onCheckedChange={onCheckedChange}
      disabled={disabled}
      aria-label={label}
      {...(native ? { render: <button type="button" />, nativeButton: true } : {})}
      className={cn(
        'relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border border-transparent bg-tertiary transition-colors data-[checked]:bg-brand data-disabled:cursor-not-allowed data-disabled:opacity-50 motion-reduce:transition-none',
        'forced-colors:forced-color-adjust-none forced-colors:border-[ButtonText] forced-colors:bg-[Canvas] forced-colors:data-[checked]:bg-[Canvas] forced-colors:data-disabled:border-[GrayText] forced-colors:data-disabled:opacity-100',
        className,
      )}
    >
      <BaseSwitch.Thumb className="block size-4 translate-x-px rounded-full bg-primary transition-transform data-[checked]:translate-x-[17px] motion-reduce:transition-none forced-colors:bg-[ButtonText] forced-colors:data-[checked]:bg-[Highlight] forced-colors:data-disabled:bg-[GrayText] forced-colors:data-[checked]:data-disabled:bg-[GrayText]" />
    </BaseSwitch.Root>
  );

  if (inlineLabel === undefined) return control;
  return (
    <label className={cn('inline-flex items-center gap-2 label-sm text-primary', disabled && 'cursor-not-allowed')}>
      {control}
      <span className="select-none">{inlineLabel}</span>
    </label>
  );
}
