import { Toggle } from '@base-ui/react/toggle';
import { ToggleGroup as BaseToggleGroup } from '@base-ui/react/toggle-group';
import { createContext, useContext, type ButtonHTMLAttributes, type HTMLAttributes, type ReactNode } from 'react';
import { cn } from './cn';
import { buttonVariants, type ButtonSize, type ButtonVariant } from './button';

const FillContext = createContext(false);

export interface ToggleGroupProps extends Omit<HTMLAttributes<HTMLDivElement>, 'children' | 'onChange'> {
  children: ReactNode;
  value?: readonly string[];
  defaultValue?: readonly string[];
  onValueChange?: (value: string[]) => void;
  multiple?: boolean;
  orientation?: 'horizontal' | 'vertical';
  loopFocus?: boolean;
  /** Share the full width on the SegmentedControl surface, for a row of choices among form fields. */
  fill?: boolean;
}

export interface ToggleGroupItemProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children' | 'value'> {
  children: ReactNode;
  value: string;
  label?: string;
  variant?: ButtonVariant;
  size?: ButtonSize;
  fullWidth?: boolean;
}

function Root({ children, value, defaultValue, onValueChange, multiple = true, fill = false, className, ...props }: ToggleGroupProps) {
  return (
    <FillContext.Provider value={fill}>
      <BaseToggleGroup
        {...props}
        multiple={multiple}
        value={value}
        defaultValue={defaultValue}
        onValueChange={(next) => onValueChange?.(next)}
        className={cn('flex items-center gap-0.5', fill && 'w-full rounded-container bg-surface-hover p-0.5', className)}
      >
        {children}
      </BaseToggleGroup>
    </FillContext.Provider>
  );
}

function Item({ children, value, label, variant = 'ghost', size = 'lg', fullWidth = false, className, disabled, kind, ...buttonProps }: ToggleGroupItemProps & { kind: 'text' | 'icon' }) {
  const fill = useContext(FillContext);
  return (
    <Toggle
      {...buttonProps}
      value={value}
      disabled={disabled}
      aria-label={label}
      className={(state) => cn(buttonVariants({ kind, variant, size, fullWidth, on: state.pressed }), fill && 'h-6 min-w-0 flex-1', fill && state.pressed && 'bg-primary', className)}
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
