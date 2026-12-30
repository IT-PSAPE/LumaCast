import { Toggle } from '@base-ui/react/toggle';
import { ToggleGroup } from '@base-ui/react/toggle-group';
import { createContext, useContext, useState, type ButtonHTMLAttributes, type HTMLAttributes, type ReactNode } from 'react';
import { cn } from './cn';
import { useFieldContext } from './field';

const rootStyles = 'flex items-center gap-0.5 rounded-container bg-surface-hover p-0.5';
const itemStyles = {
  label: 'min-h-6 rounded-control px-3 py-1 text-label-sm',
  icon: 'size-6 rounded-control p-1 *:size-4',
};
const FillContext = createContext(false);

interface RootProps extends Omit<HTMLAttributes<HTMLDivElement>, 'children' | 'onChange' | 'onValueChange'> {
  children: ReactNode;
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  fill?: boolean;
  label?: string;
}

interface ItemProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children' | 'onClick' | 'value'> {
  children: ReactNode;
  value: string;
  fill?: boolean;
  onClick?: () => void;
}

function Root({ children, value, defaultValue, onValueChange, fill = false, label, className, 'aria-label': ariaLabel, ...props }: RootProps) {
  const [uncontrolledValue, setUncontrolledValue] = useState(defaultValue ?? '');
  const selected = value ?? uncontrolledValue;
  const field = useFieldContext();
  const name = ariaLabel ?? label;
  return (
    <FillContext.Provider value={fill}>
      <ToggleGroup
        id={field?.id}
        aria-labelledby={name ? undefined : field?.labelledBy}
        aria-describedby={field?.describedBy}
        {...props}
        aria-label={name}
        multiple={false}
        value={selected ? [selected] : []}
        onValueChange={(values) => {
          const next = values[0];
          if (next === undefined || next === selected) return;
          if (value === undefined) setUncontrolledValue(next);
          onValueChange?.(next);
        }}
        className={cn(rootStyles, fill ? 'w-full' : 'w-fit', className)}
      >
        {children}
      </ToggleGroup>
    </FillContext.Provider>
  );
}

function Item({ children, value, fill, onClick, className, disabled, variant, ...rest }: ItemProps & { variant: 'icon' | 'label' }) {
  const contextFill = useContext(FillContext);
  return (
    <Toggle
      {...rest}
      value={value}
      disabled={disabled}
      onPressedChange={() => onClick?.()}
      className={(state) => cn(
        'inline-flex items-center justify-center transition-colors data-[disabled]:pointer-events-none data-[disabled]:opacity-50',
        itemStyles[variant],
        state.pressed ? 'bg-primary text-primary' : 'text-tertiary hover:text-secondary',
        (fill ?? contextFill) && 'w-full',
        className,
      )}
    >
      {children}
    </Toggle>
  );
}

function Label(props: ItemProps) {
  return <Item {...props} variant="label" />;
}

function Icon(props: ItemProps) {
  return <Item {...props} variant="icon" />;
}

export const SegmentedControl = Object.assign(Root, { Label, Icon });
