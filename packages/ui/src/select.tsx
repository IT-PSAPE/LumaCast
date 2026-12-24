import { CSPProvider } from '@base-ui/react/csp-provider';
import { Select as BaseSelect } from '@base-ui/react/select';
import { CaretDown } from './icons';
import { Children, Fragment, isValidElement, useId, useRef, useState, type FocusEvent, type ReactElement, type ReactNode } from 'react';
import { cn } from './cn';
import { cv } from './cv';
import { useFieldContext } from './field';
import { useOverlayContainer, useOverlayStackEntry } from './overlay';

const triggerVariants = cv({
  base: 'inline-flex min-w-0 cursor-pointer items-center justify-between gap-2 rounded-control bg-tertiary text-primary text-label-sm transition-colors focus:outline-none data-popup-open:bg-surface-pressed data-disabled:cursor-not-allowed data-disabled:pointer-events-none data-disabled:opacity-50',
  variants: {
    size: {
      sm: 'min-h-control-sm px-2 py-1',
      md: 'min-h-control-md px-3 py-1.5',
    },
    // Matches TextField: a persistent 1px `error` ring that replaces the brand
    // focus ring.
    invalid: {
      true: 'ring-1 ring-error',
      false: 'hover:bg-brand-subtle focus:ring-1 focus:ring-focus-ring',
    },
  },
  defaultVariants: { size: 'md', invalid: false },
});

const itemStyles = 'flex cursor-pointer select-none items-center justify-between gap-2 rounded-control text-label-sm px-2 py-1.5 text-secondary outline-none data-[highlighted]:bg-surface-hover data-[highlighted]:text-primary data-[selected]:text-brand data-disabled:cursor-not-allowed data-disabled:opacity-50';

interface OptionEntry {
  value: unknown;
  label: ReactNode;
}

export interface SelectOptionProps<T = string> {
  value: T;
  disabled?: boolean;
  /** Required when the label is rich (non-string): typeahead and the accessible name use real text. */
  textValue?: string;
  /** Shown in the closed trigger instead of the label, when the row says more than the trigger has room for. */
  selectedLabel?: string;
  children: ReactNode;
}

/** One selectable row in the popup's Options region. Its children are the label shown in the row and, without a `selectedLabel`, in the trigger. */
function SelectOption<T = string>(_: SelectOptionProps<T>): ReactNode {
  return null;
}

/** A labelled run of options (the heading row is not selectable). */
function SelectGroup({ label, children }: { label: string; children: ReactNode }) {
  return (
    <BaseSelect.Group>
      <BaseSelect.GroupLabel className="px-2 py-1 text-label-sm text-tertiary">{label}</BaseSelect.GroupLabel>
      {children}
    </BaseSelect.Group>
  );
}

/** A rule between options, for example above an action such as "New…". */
function SelectSeparator() {
  return <BaseSelect.Separator className="-mx-1 my-1 h-px bg-surface-hover" />;
}

/** The Content region: composed in the trigger before the selected value. */
function SelectContent({ children }: { children: ReactNode }) {
  return <>{children}</>;
}

export interface SelectProps<T = string> {
  value: T;
  onValueChange: (value: T) => void;
  placeholder?: string;
  disabled?: boolean;
  className?: string;
  size?: 'sm' | 'md';
  /** Accessible name for a Select outside a Field. */
  'aria-label'?: string;
  id?: string;
  /** Fires when focus genuinely leaves the closed Select; blurs caused by the popup opening are ignored. */
  onBlur?: (event: FocusEvent) => void;
  /** `Select.Option` / `Select.Group` rows form the popup's Options region; an optional `Select.Content` is composed in the trigger. */
  children?: ReactNode;
}

function isElementOf(node: ReactNode, type: unknown): node is ReactElement<{ children?: ReactNode }> {
  return isValidElement(node) && node.type === type;
}

const warnedChildren = new Set<unknown>();

// Options are read off the element tree, so a wrapper component around
// `Select.Option` is invisible to the Select; say so once per type in dev.
function warnUnrecognisedChild(child: ReactNode) {
  if (typeof process === 'undefined' || process.env?.NODE_ENV === 'production') return;
  const key = isValidElement(child) ? child.type : typeof child;
  if (warnedChildren.has(key)) return;
  warnedChildren.add(key);
  const name = isValidElement(child) && typeof child.type !== 'string'
    ? (child.type as { displayName?: string; name?: string }).displayName ?? (child.type as { name?: string }).name ?? 'a component'
    : isValidElement(child) ? `<${String(child.type)}>` : `a ${typeof child}`;
  console.error(`[ui] Select ignores ${name}: only Select.Option, Select.Group, Select.Separator and Fragments of them are read as options. Wrapper components are not expanded.`);
}

// Reads the declared options off the element tree (without rendering) so the
// trigger can show the selected label and Base UI can key items by index.
function collectOptions(children: ReactNode, out: Array<OptionEntry & { option: ReactElement<SelectOptionProps<unknown>> }> = []) {
  for (const child of Children.toArray(children)) {
    if (isElementOf(child, SelectOption)) {
      const option = child as unknown as ReactElement<SelectOptionProps<unknown>>;
      out.push({ value: option.props.value, label: option.props.selectedLabel ?? option.props.children, option });
    } else if (isElementOf(child, SelectGroup) || (isValidElement(child) && child.type === Fragment)) {
      collectOptions((child as ReactElement<{ children?: ReactNode }>).props.children, out);
    } else if (!isElementOf(child, SelectSeparator)) {
      warnUnrecognisedChild(child);
    }
  }
  return out;
}

// No tick: the selected row is already brand coloured and named in the trigger, and a tick
// would push trailing content (a status dot) out of line on that one row.
function SelectRow({ option, index }: { option: SelectOptionProps<unknown>; index: number }) {
  const label = option.textValue ?? (typeof option.children === 'string' ? option.children : undefined);
  return (
    <BaseSelect.Item value={String(index)} label={label} title={label} aria-label={option.textValue} disabled={option.disabled} className={itemStyles}>
      <BaseSelect.ItemText className="flex-1 truncate">{option.children}</BaseSelect.ItemText>
    </BaseSelect.Item>
  );
}

// Option elements are swapped for rows carrying their flat index; groups and
// fragments are rebuilt around their converted children.
function renderOptions(children: ReactNode, cursor: { next: number }): ReactNode {
  return Children.toArray(children).map((child) => {
    if (isElementOf(child, SelectOption)) {
      const option = child as unknown as ReactElement<SelectOptionProps<unknown>>;
      return <SelectRow key={child.key} option={option.props} index={cursor.next++} />;
    }
    if (isElementOf(child, SelectGroup)) {
      const group = child as unknown as ReactElement<{ label: string; children: ReactNode }>;
      return <SelectGroup key={child.key} label={group.props.label}>{renderOptions(group.props.children, cursor)}</SelectGroup>;
    }
    if (isValidElement(child) && child.type === Fragment) {
      return <Fragment key={child.key}>{renderOptions((child as ReactElement<{ children?: ReactNode }>).props.children, cursor)}</Fragment>;
    }
    return child;
  });
}

function SelectRoot<T = string>({ value, onValueChange, placeholder, disabled, className, size = 'md', id, onBlur, children, 'aria-label': ariaLabel }: SelectProps<T>) {
  const field = useFieldContext();
  const generatedId = useId();
  const controlId = field?.id ?? id ?? generatedId;
  const [open, setOpen] = useState(false);
  // Synchronous mirror of `open`: the trigger blurs as the popup opens, before state commits.
  const openRef = useRef(false);
  const { zIndex } = useOverlayStackEntry(open);
  const container = useOverlayContainer();

  // Base UI keys items by string, so any T is mapped through its flat index.
  const all = Children.toArray(children);
  const content = all.filter((child) => isElementOf(child, SelectContent));
  const optionChildren = all.filter((child) => !isElementOf(child, SelectContent));
  const flat = collectOptions(optionChildren);
  const selectedIndex = flat.findIndex((option) => Object.is(option.value, value));
  const selected = flat[selectedIndex];
  const display = selected?.label ?? placeholder ?? (typeof value === 'string' ? value : '');

  const control = (
      <BaseSelect.Root
        value={selectedIndex >= 0 ? String(selectedIndex) : null}
        disabled={disabled ?? field?.disabled}
        open={open}
        onOpenChange={(next) => {
          openRef.current = next;
          setOpen(next);
        }}
        onValueChange={(next) => {
          const option = typeof next === 'string' ? flat[Number(next)] : undefined;
          if (option) onValueChange(option.value as T);
        }}
      >
        <BaseSelect.Trigger
          id={controlId}
          aria-label={ariaLabel}
          aria-labelledby={ariaLabel ? undefined : field?.labelledBy}
          onBlur={onBlur ? (event) => { if (!openRef.current) onBlur(event); } : undefined}
          aria-invalid={field?.invalid || undefined}
          aria-describedby={field?.describedBy}
          className={cn(triggerVariants({ size, invalid: Boolean(field?.invalid) }), 'w-full', className)}
        >
          {content}
          <BaseSelect.Value className={cn('flex-1 truncate text-left', !selected && 'text-tertiary')}>{display}</BaseSelect.Value>
          <BaseSelect.Icon className="shrink-0 text-tertiary">
            <CaretDown className="size-icon-sm" aria-hidden="true" />
          </BaseSelect.Icon>
        </BaseSelect.Trigger>
        <BaseSelect.Portal container={container}>
          <BaseSelect.Positioner sideOffset={4} className="pointer-events-auto outline-none" style={{ zIndex }}>
            {/* As wide as the trigger; a small trigger may open up to 12rem. Longer names are cut off, never wider than that. */}
            <BaseSelect.Popup className="max-h-80 w-max min-w-(--anchor-width) max-w-[max(var(--anchor-width),12rem)] overflow-y-auto rounded-surface border border-primary bg-primary p-1 shadow-popover">
              {renderOptions(optionChildren, { next: 0 })}
            </BaseSelect.Popup>
          </BaseSelect.Positioner>
        </BaseSelect.Portal>
      </BaseSelect.Root>
  );
  return <CSPProvider disableStyleElements>{control}</CSPProvider>;
}

export const Select = Object.assign(SelectRoot, { Option: SelectOption, Group: SelectGroup, Separator: SelectSeparator, Content: SelectContent });
