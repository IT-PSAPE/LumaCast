import { Tabs as BaseTabs } from '@base-ui/react/tabs';
import { createContext, useContext, type ReactNode } from 'react';
import { cn } from './cn';
import { cv } from './cv';
import { useToolbarSize } from './toolbar';

// Tabs switches between views and owns the panels for them. It is not
// SegmentedControl, which picks a value and has no panels. Keep them distinct.
//
// A tab is as tall as the toolbar row it sits in (sm 36, md 48), so tabs fill
// the row and the active line lands on its bottom edge.

type Orientation = 'horizontal' | 'vertical';
type Variant = 'underline' | 'plain';
type Size = 'sm' | 'md';

export interface TabsProps {
  value: string;
  onValueChange: (value: string) => void;
  orientation?: Orientation;
  variant?: Variant;
  /** Defaults to the surrounding Toolbar: `sm` in a small one, `md` in a medium or large one. `sm` elsewhere. */
  size?: Size;
  'aria-label'?: string;
  'aria-labelledby'?: string;
  'aria-describedby'?: string;
  className?: string;
  children: ReactNode;
}

export interface TabsListProps {
  'aria-label'?: string;
  'aria-labelledby'?: string;
  /** Rule along the list's edge (underline only). `false` when the row around the list draws it: the tabs then sit on that rule. Default true. */
  divided?: boolean;
  className?: string;
  children: ReactNode;
}

export interface TabsTabProps {
  value: string;
  disabled?: boolean;
  icon?: ReactNode;
  badge?: ReactNode;
  'aria-label'?: string;
  'aria-labelledby'?: string;
  'aria-describedby'?: string;
  className?: string;
  children: ReactNode;
}

export interface TabsPanelProps {
  value: string;
  'aria-label'?: string;
  'aria-labelledby'?: string;
  'aria-describedby'?: string;
  className?: string;
  children: ReactNode;
}

// Tab styling depends on Root props; Base UI's own context carries the rest.
interface TabsStyleValue {
  orientation: Orientation;
  variant: Variant;
  size: Size;
}

const TabsStyleContext = createContext<TabsStyleValue | null>(null);

function useTabsStyle() {
  const context = useContext(TabsStyleContext);
  if (!context) throw new Error('Tabs sub-components must be used within Tabs');
  return context;
}

// The rule is an inset shadow, not a border: the active line paints over it, so
// the list stays exactly one tab tall and a scrolling list cannot clip the line.
const listStyles = cv({
  // Base UI measures tab offsets relative to the list when scrolling to the active tab.
  base: 'relative flex',
  variants: {
    orientation: {
      horizontal: 'flex-row items-center',
      vertical: 'flex-col items-stretch gap-0.5',
    },
    variant: {
      underline: '',
      plain: 'gap-2',
    },
    divided: { true: '', false: '' },
  },
  compoundVariants: [
    { variant: 'underline', orientation: 'horizontal', divided: true, class: 'inset-shadow-[0_-1px_0_var(--border-color-primary)]' },
    { variant: 'underline', orientation: 'vertical', divided: true, class: 'inset-shadow-[-1px_0_0_var(--border-color-primary)]' },
    { variant: 'underline', orientation: 'horizontal', divided: false, class: '-mb-px self-stretch' },
  ],
  defaultVariants: { orientation: 'horizontal', variant: 'underline', divided: true },
});

const tabStyles = cv({
  base: [
    'flex cursor-pointer items-center gap-1.5 outline-none transition-colors',
    'text-tertiary hover:bg-surface-hover hover:text-secondary data-[active]:text-primary',
    'focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus-ring',
    'data-[disabled]:pointer-events-none data-[disabled]:opacity-50',
  ],
  variants: {
    orientation: {
      horizontal: 'justify-center',
      vertical: 'justify-start text-left',
    },
    variant: {
      underline: 'border-transparent data-[active]:border-brand data-[active]:text-brand',
      plain: 'data-[active]:text-primary',
    },
    size: {
      sm: 'text-label-sm min-h-toolbar-sm px-2',
      md: 'text-label-sm min-h-toolbar-md px-3',
    },
  },
  compoundVariants: [
    { variant: 'underline', orientation: 'horizontal', class: 'border-b-2' },
    { variant: 'underline', orientation: 'vertical', class: 'w-full justify-start border-r-2' },
  ],
  defaultVariants: { orientation: 'horizontal', variant: 'underline', size: 'sm' },
});

function Root({
  value,
  onValueChange,
  orientation = 'horizontal',
  variant = 'underline',
  size: sizeProp,
  'aria-label': ariaLabel,
  'aria-labelledby': ariaLabelledby,
  'aria-describedby': ariaDescribedby,
  className,
  children,
}: TabsProps) {
  const toolbarSize = useToolbarSize();
  const size = sizeProp ?? (toolbarSize === null || toolbarSize === 'sm' ? 'sm' : 'md');
  return (
    <TabsStyleContext.Provider value={{ orientation, variant, size }}>
      <BaseTabs.Root
        value={value}
        orientation={orientation}
        aria-label={ariaLabel}
        aria-labelledby={ariaLabelledby}
        aria-describedby={ariaDescribedby}
        onValueChange={(next) => {
          if (typeof next === 'string') onValueChange(next);
        }}
        className={cn(orientation === 'vertical' ? 'flex flex-row' : 'flex flex-col', className)}
      >
        {children}
      </BaseTabs.Root>
    </TabsStyleContext.Provider>
  );
}

function List({ divided, className, children, 'aria-label': ariaLabel, 'aria-labelledby': ariaLabelledby }: TabsListProps) {
  const { orientation, variant } = useTabsStyle();
  return (
    <BaseTabs.List
      activateOnFocus
      aria-label={ariaLabel}
      aria-labelledby={ariaLabelledby}
      className={listStyles({ orientation, variant, divided, className })}>
      {children}
    </BaseTabs.List>
  );
}

function Tab({
  value,
  disabled,
  icon,
  badge,
  'aria-label': ariaLabel,
  'aria-labelledby': ariaLabelledby,
  'aria-describedby': ariaDescribedby,
  className,
  children,
}: TabsTabProps) {
  const { orientation, variant, size } = useTabsStyle();
  return (
    <BaseTabs.Tab
      value={value}
      disabled={disabled}
      aria-label={ariaLabel}
      aria-labelledby={ariaLabelledby}
      aria-describedby={ariaDescribedby}
      className={tabStyles({ orientation, variant, size, className })}
    >
      {icon}
      <span className="truncate">{children}</span>
      {badge ? <span className="ml-auto text-tertiary">{badge}</span> : null}
    </BaseTabs.Tab>
  );
}

// Base UI unmounts inactive panels by default and wires aria-labelledby to the tab.
// aria-labelledby is spread only when supplied so an undefined value cannot clobber that wiring.
// `id` is deliberately not exposed: Base UI registers its generated panel id for the tab's
// aria-controls, and a caller id would replace the DOM id but not the registered one.
function Panel({
  value,
  'aria-label': ariaLabel,
  'aria-labelledby': ariaLabelledby,
  'aria-describedby': ariaDescribedby,
  className,
  children,
}: TabsPanelProps) {
  return (
    <BaseTabs.Panel
      value={value}
      aria-label={ariaLabel}
      {...(ariaLabelledby ? { 'aria-labelledby': ariaLabelledby } : null)}
      aria-describedby={ariaDescribedby}
      className={cn('min-h-0 min-w-0 flex-1', className)}
    >
      {children}
    </BaseTabs.Panel>
  );
}

export const Tabs = Object.assign(Root, { List, Tab, Panel });
