import { Toggle } from '@base-ui/react/toggle';
import { ToggleGroup as BaseToggleGroup } from '@base-ui/react/toggle-group';
import type { ButtonHTMLAttributes, HTMLAttributes, ReactNode } from 'react';
import { cn } from './cn';
import { buttonVariants, type ButtonShape, type ButtonSize, type ButtonVariant } from './button';

export interface ToggleGroupProps extends Omit<HTMLAttributes<HTMLDivElement>, 'children' | 'onChange'> {
  children: ReactNode;
  value?: readonly string[];
  defaultValue?: readonly string[];
  onValueChange?: (value: string[]) => void;
  multiple?: boolean;
  orientation?: 'horizontal' | 'vertical';
  loopFocus?: boolean;
}

export interface ToggleGroupItemProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children' | 'value'> {
  children: ReactNode;
  value: string;
  label?: string;
  variant?: ButtonVariant;
  size?: ButtonSize;
  shape?: ButtonShape;
  fullWidth?: boolean;
  iconPosition?: 'leading' | 'trailing';
}

function Root({ children, value, defaultValue, onValueChange, multiple = true, className, ...props }: ToggleGroupProps) {
  return (
    <BaseToggleGroup
      {...props}
      multiple={multiple}
      value={value}
      defaultValue={defaultValue}
      onValueChange={(next) => onValueChange?.(next)}
      className={cn('flex items-center gap-0.5', className)}
    >
      {children}
    </BaseToggleGroup>
  );
}

function Item({ children, value, label, variant = 'ghost', size = 'md', shape = 'box', fullWidth = false, iconPosition = 'leading', className, disabled, kind, ...buttonProps }: ToggleGroupItemProps & { kind: 'text' | 'icon' }) {
  return (
    <Toggle
      {...buttonProps}
      value={value}
      disabled={disabled}
      aria-label={label}
      className={(state) => cn(buttonVariants({ kind, variant, size, shape, fullWidth, iconPosition, on: state.pressed }), className)}
    >
      {children}
    </Toggle>
  );
}

function Button(props: ToggleGroupItemProps) {
  return <Item {...props} kind="text" />;
}

function Icon(props: ToggleGroupItemProps) {
  return <Item {...props} kind="icon" />;
}

export const ToggleGroup = Object.assign(Root, { Button, Icon });
