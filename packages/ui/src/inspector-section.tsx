import { Collapsible } from '@base-ui/react/collapsible';
import { createContext, useContext, type ReactNode } from 'react';
import { cn } from './cn';
import { Label } from './text';

// The section of an inspector panel: a title over its controls, divided from the next section by a line that runs to
// both edges of the panel. `Section` is the inset one for settings pages and dialogs.

const CollapsibleContext = createContext(false);
const rootStyles = 'border-b border-secondary';

interface PartProps {
  children: ReactNode;
}

export interface InspectorSectionRootProps extends PartProps {
  /** Supplying it makes the title a button that shows and hides the body. Omit it for a section that is always open. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}

function Root({ open, onOpenChange, children }: InspectorSectionRootProps) {
  if (open === undefined) return <div className={rootStyles}>{children}</div>;
  return (
    <CollapsibleContext.Provider value>
      <Collapsible.Root open={open} onOpenChange={(next) => onOpenChange?.(next)} className={rootStyles}>{children}</Collapsible.Root>
    </CollapsibleContext.Provider>
  );
}

function Header({ children }: PartProps) {
  const collapsible = useContext(CollapsibleContext);
  const title = typeof children === 'string' ? <Label.sm tone="primary">{children}</Label.sm> : children;
  const row = 'flex h-row-lg items-center px-2';
  if (!collapsible) return <h3 className={cn('m-0', row)}>{title}</h3>;
  return (
    <h3 className="m-0">
      <Collapsible.Trigger className={cn(row, 'w-full cursor-pointer text-left outline-none hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus-ring')}>
        {title}
      </Collapsible.Trigger>
    </h3>
  );
}

function Body({ children }: PartProps) {
  const collapsible = useContext(CollapsibleContext);
  const body = <div className="flex flex-col gap-2 px-2 py-3">{children}</div>;
  return collapsible ? <Collapsible.Panel>{body}</Collapsible.Panel> : body;
}

/** `columns` gives the row's controls equal widths, so rows line up with each other. */
function Row({ columns, children }: PartProps & { columns?: 2 }) {
  return <div className={columns === 2 ? 'grid grid-cols-2 gap-1' : 'flex gap-1'}>{children}</div>;
}

export const InspectorSection = Object.assign(Root, { Root, Header, Body, Row });
