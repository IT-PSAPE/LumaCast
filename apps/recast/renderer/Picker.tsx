import { Button, CaretDown, cn, DropdownMenu } from '@lumacast/ui';
import type { ReactNode } from 'react';

interface PickerProps {
  /** What is being chosen, for people who cannot see where the menu sits. */
  label: string;
  value: string;
  disabled?: boolean;
  className?: string;
  menuClassName?: string;
  children: ReactNode;
}

/** A menu in the bottom bar. It opens upwards and ticks what is chosen. */
function Root({ label, value, disabled, className, menuClassName, children }: PickerProps) {
  return <DropdownMenu side="top" disabled={disabled} label={label}
    className={cn('max-h-[calc(100vh-7rem)] w-42 bg-tertiary', menuClassName)}
    trigger={<Button disabled={disabled} label={`${label}, ${value}`} className={cn('shrink-0 justify-between gap-2', className)}>
      <span className="truncate">{value}</span><CaretDown aria-hidden="true" className="size-icon-sm shrink-0 text-tertiary" />
    </Button>}>
    {children}
  </DropdownMenu>;
}

function Heading({ children }: { children: ReactNode }) {
  return <div className="select-none px-2 py-1.5 text-body-sm text-tertiary">{children}</div>;
}

export const Picker = Object.assign(Root, { Heading, Item: DropdownMenu.Item, Separator: DropdownMenu.Separator });
