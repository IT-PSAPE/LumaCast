import { Collapsible } from '@base-ui/react/collapsible';
import { createContext, useContext, useId, useMemo, useState, type ReactNode } from 'react';
import { Checkbox } from './checkbox';
import { cn } from './cn';
import { CaretRight } from './icons';
import { Label } from './text';

// The section of a property panel: a title over its controls, divided from the next section by a line that runs to
// both edges of the panel. The title opens and closes the section with an arrow, or switches the thing it describes
// on and off with a box. `Section` is the inset one for settings pages and dialogs.

interface SectionsValue {
  isOpen: (id: string) => boolean;
  setOpen: (id: string, open: boolean) => void;
}

const SectionsContext = createContext<SectionsValue | null>(null);

function readChoices(storageKey: string): Record<string, boolean> {
  try {
    const stored: unknown = JSON.parse(window.localStorage.getItem(storageKey) ?? '{}');
    return stored && typeof stored === 'object' ? stored as Record<string, boolean> : {};
  } catch {
    return {};
  }
}

export interface InspectorSectionsProps {
  /** Where the choices are kept, so a section stays closed on the next thing you select and the next time you open the app. */
  storageKey: string;
  /** Ids of the sections that start closed. The rest start open. */
  closedAtFirst?: readonly string[];
  children: ReactNode;
}

const NONE: readonly string[] = [];

/** Remembers which sections are open, by their `id`. */
export function InspectorSections({ storageKey, closedAtFirst = NONE, children }: InspectorSectionsProps) {
  const [choices, setChoices] = useState(() => readChoices(storageKey));
  const value = useMemo<SectionsValue>(() => ({
    isOpen: (id) => choices[id] ?? !closedAtFirst.includes(id),
    setOpen: (id, open) => {
      const next = { ...choices, [id]: open };
      setChoices(next);
      window.localStorage.setItem(storageKey, JSON.stringify(next));
    },
  }), [choices, closedAtFirst, storageKey]);
  return <SectionsContext.Provider value={value}>{children}</SectionsContext.Provider>;
}

interface SectionValue {
  titleId?: string;
  kind: 'plain' | 'collapsible' | 'switch';
  enabled?: boolean;
  onEnabledChange?: (enabled: boolean) => void;
  disabled?: boolean;
}

const SectionContext = createContext<SectionValue>({ kind: 'plain' });
const rootStyles = 'border-b border-secondary';

interface PartProps {
  children: ReactNode;
}

export interface InspectorSectionRootProps extends PartProps {
  /** Makes the title open and close the section. `InspectorSections` around it remembers the choice. */
  id?: string;
  /** Opens and closes the section from outside instead. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Puts an on/off box in the title. The controls show only while it is on. */
  enabled?: boolean;
  onEnabledChange?: (enabled: boolean) => void;
  /** Turns off the controls and the on/off box. The section still opens and closes. */
  disabled?: boolean;
}

function Root({ id, open, onOpenChange, enabled, onEnabledChange, disabled = false, children }: InspectorSectionRootProps) {
  const sections = useContext(SectionsContext);
  const kind = enabled !== undefined ? 'switch' : id !== undefined || open !== undefined ? 'collapsible' : 'plain';
  const titleId = useId();
  const section = useMemo(() => ({ kind, titleId, enabled, onEnabledChange, disabled } as const), [kind, titleId, enabled, onEnabledChange, disabled]);
  // Named by its title, so two sections' "Color" rows can be told apart without seeing them.
  const group = kind === 'plain' ? undefined : { role: 'group', 'aria-labelledby': titleId };

  if (kind !== 'collapsible') return <SectionContext.Provider value={section}><div {...group} className={rootStyles}>{children}</div></SectionContext.Provider>;

  const remembered = open === undefined && id !== undefined && sections ? sections : null;
  return (
    <SectionContext.Provider value={section}>
      <Collapsible.Root
        {...group}
        {...(remembered ? { open: remembered.isOpen(id!) } : open === undefined ? { defaultOpen: true } : { open })}
        onOpenChange={(next) => { remembered?.setOpen(id!, next); onOpenChange?.(next); }}
        className={rootStyles}
      >
        {children}
      </Collapsible.Root>
    </SectionContext.Provider>
  );
}

const rowStyles = 'flex h-row-lg w-full items-center gap-2 px-3';
const hoverStyles = 'cursor-pointer hover:bg-surface-hover';

/** `actions` sit beside the title and do not open or close the section. */
function Header({ actions, children }: PartProps & { actions?: ReactNode }) {
  const { kind, titleId, enabled = false, onEnabledChange, disabled } = useContext(SectionContext);
  const title = typeof children === 'string' ? <Label.sm id={titleId} tone="primary" className="min-w-0 flex-1 truncate">{children}</Label.sm> : children;
  if (kind === 'plain') return <h3 className={cn('m-0', rowStyles)}>{title}</h3>;
  if (kind === 'switch') {
    return (
      <h3 className="m-0">
        <Checkbox
          checked={enabled}
          onCheckedChange={(next) => onEnabledChange?.(next)}
          disabled={disabled}
          label={title}
          className={cn(rowStyles, 'flex-row-reverse', !disabled && hoverStyles)}
        />
      </h3>
    );
  }
  const heading = (
    <h3 className="m-0">
      <Collapsible.Trigger className={cn(rowStyles, hoverStyles, 'group/title text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus-ring')}>
        {title}
        <CaretRight aria-hidden="true" className="size-icon-sm shrink-0 text-tertiary transition-transform motion-reduce:transition-none group-data-[panel-open]/title:rotate-90" />
      </Collapsible.Trigger>
    </h3>
  );
  // Over the row, just before its arrow, so the arrows of all sections stay in line.
  return actions === undefined ? heading : <div className="group/heading relative">{heading}<div className="absolute inset-y-0 right-7 flex items-center gap-1">{actions}</div></div>;
}

// A section with no title starts with the space its title would have given it.
const bodyStyles = 'm-0 flex min-w-0 flex-col gap-2 border-0 px-3 pb-3 pt-0';

function Body({ children }: PartProps) {
  const { kind, enabled, disabled } = useContext(SectionContext);
  if (kind === 'switch' && !enabled) return null;
  const styles = cn(bodyStyles, kind === 'plain' && 'first:pt-3');
  const body = disabled ? <fieldset disabled className={styles}>{children}</fieldset> : <div className={styles}>{children}</div>;
  return kind === 'collapsible' ? <Collapsible.Panel>{body}</Collapsible.Panel> : body;
}

/** `columns` gives the row's controls equal widths, so rows line up with each other. */
function Row({ columns, children }: PartProps & { columns?: 2 | 3 }) {
  return <div className={columns === 2 ? 'grid grid-cols-2 gap-2' : columns === 3 ? 'grid grid-cols-3 gap-2' : 'flex items-center gap-2'}>{children}</div>;
}

export const InspectorSection = Object.assign(Root, { Root, Header, Body, Row });
