import { CaretDown, CaretRight } from './icons';
import { Accordion as BaseAccordion } from '@base-ui/react/accordion';
import { Children, createContext, isValidElement, useContext, useRef, type ReactNode, type RefObject } from 'react';
import { cn } from './cn';
import { cv } from './cv';
import { Label } from './text';

// Built on Base UI's Accordion: it owns the animated-height CSS variable,
// aria-expanded/aria-controls wiring, roving arrow-key/Home/End focus and
// controlled/uncontrolled state.

type Variant = 'plain' | 'bordered';
type Size = 'sm' | 'md';
/** Leading puts the caret before the title; trailing puts it at the row's end, after the actions. */
type ChevronPlacement = 'leading' | 'trailing';
/** Row sides: the accordion's own, or the dialog's 16 px so rows line up with its header and footer. */
type Inset = 'default' | 'dialog';

export interface AccordionProps {
  value?: string[];
  onValueChange?: (value: string[]) => void;
  defaultValue?: string[];
  multiple?: boolean;
  variant?: Variant;
  size?: Size;
  chevron?: ChevronPlacement;
  inset?: Inset;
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
export interface AccordionLeadingProps {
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

interface StyleState { variant: Variant; size: Size; chevron: ChevronPlacement; inset: Inset }
const StyleContext = createContext<StyleState>({ variant: 'plain', size: 'md', chevron: 'leading', inset: 'default' });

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
    inset: { default: '', dialog: 'px-4' },
  },
});

const triggerStyles = cv({
  base: 'group/trigger flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left text-primary outline-none hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus-ring data-[disabled]:cursor-not-allowed data-[disabled]:opacity-50',
  variants: {
    size: { sm: 'py-1.5', md: 'py-2' },
  },
});

// The panel's sides match the header's, so content lines up under a leading control.
const panelContentStyles = cv({
  variants: {
    size: { sm: 'px-2 pb-2', md: 'px-3 pb-3' },
    inset: { default: '', dialog: 'px-4' },
  },
});

function Root({
  value,
  onValueChange,
  defaultValue,
  multiple = true,
  variant = 'plain',
  size = 'md',
  chevron = 'leading',
  inset = 'default',
  className,
  children,
}: AccordionProps) {
  // Controlled only when `value` is supplied: Base UI treats an `undefined`
  // value as uncontrolled and `defaultValue` is ignored once controlled, so a
  // controlled consumer's state is the single source of truth.
  return (
    <StyleContext.Provider value={{ variant, size, chevron, inset }}>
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
    <CaretRight
      aria-hidden="true"
      className="size-icon-md shrink-0 text-tertiary transition-transform motion-reduce:transition-none group-data-[panel-open]/trigger:rotate-90"
    />
  );
}

// The trailing caret sits after the actions, outside the trigger button, so it
// can't be the button itself. It is a pointer target only; the trigger keeps
// the keyboard and screen-reader role.
function TrailingChevron({ triggerRef }: { triggerRef: RefObject<HTMLButtonElement | null> }) {
  const item = useContext(ItemContext);
  return (
    <span
      aria-hidden="true"
      onClick={() => triggerRef.current?.click()}
      className={cn('flex shrink-0 items-center text-tertiary', item?.disabled ? 'opacity-50' : 'cursor-pointer hover:text-secondary')}
    >
      <CaretDown className={cn('size-icon-md transition-transform motion-reduce:transition-none', item?.open && 'rotate-180')} />
    </span>
  );
}

/** A trigger for custom rows. Keep editable controls and actions as siblings. */
function Trigger({ 'aria-label': ariaLabel, className, headerClassName, children, triggerRef }: AccordionTriggerProps & { triggerRef?: RefObject<HTMLButtonElement | null> }) {
  const { size, chevron } = useContext(StyleContext);
  return (
    <BaseAccordion.Header className={cn('m-0 flex min-w-0 flex-1', headerClassName)}>
      <BaseAccordion.Trigger ref={triggerRef} aria-label={ariaLabel} className={cn(triggerStyles({ size }), className)}>
        {chevron === 'leading' ? <Chevron /> : null}
        {children !== undefined ? (
          <span className="flex min-w-0 flex-1 items-center gap-2">
            {Children.map(children, (child) => typeof child === 'string' || typeof child === 'number'
              ? <Label.md tone="primary">{child}</Label.md>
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

function Leading(_props: AccordionLeadingProps): null {
  // Slot marker: a control (a checkbox) that starts the row. Header renders it
  // before the trigger as a sibling: an interactive control can't sit inside a button.
  return null;
}

function Header({ className, children }: AccordionHeaderProps) {
  const { size, chevron, inset } = useContext(StyleContext);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const headerContent: ReactNode[] = [];
  let actions: ReactNode = null;
  let leading: ReactNode = null;
  for (const child of Children.toArray(children)) {
    if (isValidElement<{ children: ReactNode }>(child) && child.type === Actions) actions = child.props.children;
    else if (isValidElement<{ children: ReactNode }>(child) && child.type === Leading) leading = child.props.children;
    else headerContent.push(child);
  }
  // With a control or chevron beside the trigger, the whole row is one
  // target, so the whole row lights up rather than the strip between them.
  const wholeRow = Boolean(leading) || chevron === 'trailing';
  return (
    <div className={cn(headerRowStyles({ size, inset }), wholeRow && 'hover:bg-surface-hover', className)}>
      {leading ? <div className="flex shrink-0 items-center pr-2">{leading}</div> : null}
      <Trigger triggerRef={triggerRef} className={wholeRow ? 'hover:bg-transparent' : undefined}>{headerContent}</Trigger>
      {actions ? <div className="flex shrink-0 items-center gap-1">{actions}</div> : null}
      {chevron === 'trailing' ? <TrailingChevron triggerRef={triggerRef} /> : null}
    </div>
  );
}

function Panel({ className, keepMounted = false, children }: AccordionPanelProps) {
  const { size, inset } = useContext(StyleContext);
  return (
    <BaseAccordion.Panel keepMounted={keepMounted} className="h-(--accordion-panel-height) overflow-hidden transition-[height] duration-(--motion-duration-base) ease-out data-[ending-style]:h-0 data-[starting-style]:h-0 motion-reduce:transition-none">
      <div className={cn(panelContentStyles({ size, inset }), className)}>{children}</div>
    </BaseAccordion.Panel>
  );
}

/** `Content` is the composable-API name for `Panel`. */
export const Accordion = Object.assign(Root, { Item, Header, Leading, Actions, Panel, Trigger, Content: Panel });
