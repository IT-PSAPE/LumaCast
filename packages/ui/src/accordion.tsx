import { Accordion as BaseAccordion } from '@base-ui/react/accordion';
import { Children, createContext, isValidElement, useContext, type ReactNode } from 'react';
import { cn } from './cn';
import { cv } from './cv';
import { Label } from './text';

// Built on Base UI's Accordion: it owns the animated-height CSS variable,
// aria-expanded/aria-controls wiring, roving arrow-key/Home/End focus and
// controlled/uncontrolled state.

type Variant = 'plain' | 'bordered';
type Size = 'sm' | 'md';

export interface AccordionProps {
  value?: string[];
  onValueChange?: (value: string[]) => void;
  defaultValue?: string[];
  multiple?: boolean;
  variant?: Variant;
  size?: Size;
  className?: string;
  children: ReactNode;
}
export interface AccordionItemProps {
  value: string;
  disabled?: boolean;
  className?: string;
  children: ReactNode;
}
export interface AccordionHeaderProps {
  className?: string;
  children: ReactNode;
}
export interface AccordionActionsProps {
  children: ReactNode;
}
export interface AccordionPanelProps {
  className?: string;
  /** Keep the content mounted while collapsed (hidden), so uncommitted input inside it survives. Default false. */
  keepMounted?: boolean;
  children: ReactNode;
}

export interface AccordionTriggerProps {
  /** Accessible name when the visible children are not text. */
  'aria-label'?: string;
  /** Classes for the trigger button. */
  className?: string;
  /** Classes for the heading that wraps the trigger (e.g. `flex-none` when the trigger must not stretch). */
  headerClassName?: string;
  children?: ReactNode;
}
export interface AccordionContentProps {
  className?: string;
  keepMounted?: boolean;
  children: ReactNode;
}
export interface AccordionItemState {
  value: string;
  open: boolean;
  disabled: boolean;
}

const ItemContext = createContext<AccordionItemState | null>(null);

/** State of the enclosing `Accordion.Item`, for custom header rows. Throws outside an item. */
export function useAccordionItem(): AccordionItemState {
  const state = useContext(ItemContext);
  if (!state) throw new Error('useAccordionItem must be used inside Accordion.Item');
  return state;
}

const StyleContext = createContext<{ variant: Variant; size: Size }>({ variant: 'plain', size: 'md' });

const rootStyles = cv({
  base: 'flex flex-col',
  variants: {
    variant: { plain: '', bordered: '' },
  },
});

const itemStyles = cv({
  variants: {
    variant: {
      plain: '',
      bordered: 'border-b border-secondary first:border-t',
    },
  },
});

const headerRowStyles = cv({
  base: 'flex items-center gap-1',
  variants: {
    size: { sm: 'px-2', md: 'px-3' },
  },
});

const triggerStyles = cv({
  base: 'group/trigger flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left text-primary outline-none hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus-ring data-[disabled]:cursor-not-allowed data-[disabled]:opacity-50',
  variants: {
    size: { sm: 'py-1.5', md: 'py-2' },
  },
});

const panelContentStyles = cv({
  variants: {
    size: { sm: 'px-2 pb-2', md: 'px-3 pb-3' },
  },
});

function Root({
  value,
  onValueChange,
  defaultValue,
  multiple = true,
  variant = 'plain',
  size = 'md',
  className,
  children,
}: AccordionProps) {
  // Controlled only when `value` is supplied: Base UI treats an `undefined`
  // value as uncontrolled and `defaultValue` is ignored once controlled, so a
  // controlled consumer's state is the single source of truth.
  return (
    <StyleContext.Provider value={{ variant, size }}>
      <BaseAccordion.Root
        multiple={multiple}
        value={value}
        defaultValue={value === undefined ? defaultValue : undefined}
        onValueChange={(next) => onValueChange?.(next.map(String))}
        className={rootStyles({ variant, className })}
      >
        {children}
      </BaseAccordion.Root>
    </StyleContext.Provider>
  );
}

function Item({ value, disabled, className, children }: AccordionItemProps) {
  const { variant } = useContext(StyleContext);
  return (
    <BaseAccordion.Item
      value={value}
      disabled={disabled}
      className={itemStyles({ variant, className })}
      render={(props, state) => (
        <div {...props}>
          <ItemContext.Provider value={{ value, open: state.open, disabled: Boolean(disabled) }}>
            {children}
          </ItemContext.Provider>
        </div>
      )}
    />
  );
}

function Chevron() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="size-4 shrink-0 text-tertiary transition-transform motion-reduce:transition-none group-data-[panel-open]/trigger:rotate-90"
    >
      <path d="m9 18 6-6-6-6" />
    </svg>
  );
}

/** A trigger for custom rows. Keep editable controls and actions as siblings. */
function Trigger({ 'aria-label': ariaLabel, className, headerClassName, children }: AccordionTriggerProps) {
  const { size } = useContext(StyleContext);
  const HeaderLabel = size === 'sm' ? Label.sm : Label.md;
  return (
    <BaseAccordion.Header className={cn('m-0 flex min-w-0 flex-1', headerClassName)}>
      <BaseAccordion.Trigger aria-label={ariaLabel} className={cn(triggerStyles({ size }), className)}>
        <Chevron />
        {children !== undefined ? (
          <span className="flex min-w-0 flex-1 items-center gap-2">
            {Children.map(children, (child) => typeof child === 'string' || typeof child === 'number'
              ? <HeaderLabel tone="primary">{child}</HeaderLabel>
              : child)}
          </span>
        ) : null}
      </BaseAccordion.Trigger>
    </BaseAccordion.Header>
  );
}

function Actions(_props: AccordionActionsProps): null {
  // Slot marker: Header renders this region beside its trigger, never inside it.
  return null;
}

function Header({ className, children }: AccordionHeaderProps) {
  const { size } = useContext(StyleContext);
  const headerContent: ReactNode[] = [];
  let actions: ReactNode = null;
  for (const child of Children.toArray(children)) {
    if (isValidElement<{ children: ReactNode }>(child) && child.type === Actions) actions = child.props.children;
    else headerContent.push(child);
  }
  return (
    <div className={headerRowStyles({ size, className })}>
      <Trigger>{headerContent}</Trigger>
      {actions ? <div className="flex shrink-0 items-center gap-1">{actions}</div> : null}
    </div>
  );
}

function Panel({ className, keepMounted = false, children }: AccordionPanelProps) {
  const { size } = useContext(StyleContext);
  return (
    <BaseAccordion.Panel keepMounted={keepMounted} className="h-(--accordion-panel-height) overflow-hidden transition-[height] duration-200 ease-out data-[ending-style]:h-0 data-[starting-style]:h-0 motion-reduce:transition-none">
      <div className={cn(panelContentStyles({ size }), className)}>{children}</div>
    </BaseAccordion.Panel>
  );
}

/** `Content` is the composable-API name for `Panel`. */
export const Accordion = Object.assign(Root, { Item, Header, Actions, Panel, Trigger, Content: Panel });
