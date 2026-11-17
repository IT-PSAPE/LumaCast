import { Children, createContext, isValidElement, useContext, type CSSProperties, type ReactNode } from 'react';
import { cn } from './cn';
import { cv } from './cv';
import { Field } from './field';
import { Label } from './text';

type Density = 'compact' | 'comfortable';
const SectionDensityContext = createContext<Density>('comfortable');

export interface SectionProps {
  density?: Density;
  className?: string;
  children: ReactNode;
}
export interface SectionHeaderProps {
  className?: string;
  /** Heading content and optional Section.Actions. */
  children: ReactNode;
}
export interface SectionActionsProps {
  children: ReactNode;
}
export interface SectionBodyProps {
  className?: string;
  children: ReactNode;
}
export interface SectionRowProps {
  /** Visible label. Omit for a label-less row (e.g. controls with their own hidden labels). */
  label?: string;
  /** `2` lays children out as an equal two-column grid. Default 1 (single control). */
  columns?: 1 | 2;
  /** Id of the control the label names (forwarded to Field). */
  htmlFor?: string;
  hint?: string;
  error?: string;
  disabled?: boolean;
  /** `inline`: label beside the control. `stacked`: label above it. */
  layout?: 'inline' | 'stacked';
  /** Inline label column width in px or any CSS length. Default 6rem. */
  labelWidth?: number | string;
  className?: string;
  children: ReactNode;
}

const rootStyles = cv({
  base: 'flex min-w-0 flex-col',
  variants: { density: { compact: 'gap-1', comfortable: 'gap-2' } },
});
const headerStyles = cv({
  base: 'flex min-w-0 items-center gap-1',
  variants: { density: { compact: 'py-1', comfortable: 'py-1.5' } },
});
const bodyStyles = cv({
  base: 'flex min-w-0 flex-col',
  variants: { density: { compact: 'gap-1.5', comfortable: 'gap-3' } },
});

function Actions(_props: SectionActionsProps): null {
  // Header places actions alongside the heading.
  return null;
}

function Root({ density = 'comfortable', className, children }: SectionProps) {
  return <SectionDensityContext.Provider value={density}><div className={rootStyles({ density, className })}>{children}</div></SectionDensityContext.Provider>;
}

function Header({ className, children }: SectionHeaderProps) {
  const density = useContext(SectionDensityContext);
  const HeaderLabel = density === 'compact' ? Label.xs : Label.sm;
  const content: ReactNode[] = [];
  let actions: ReactNode = null;
  for (const child of Children.toArray(children)) {
    if (isValidElement<SectionActionsProps>(child) && child.type === Actions) actions = child.props.children;
    else content.push(child);
  }
  return (
    <div className={headerStyles({ density, className })}>
      <h3 className="m-0 flex min-w-0 flex-1 items-center gap-1">
        {Children.map(content, (child) => typeof child === 'string' || typeof child === 'number'
          ? <HeaderLabel tone="primary">{child}</HeaderLabel>
          : child)}
      </h3>
      {actions ? <div className="flex shrink-0 items-center gap-1">{actions}</div> : null}
    </div>
  );
}

function Body({ className, children }: SectionBodyProps) {
  const density = useContext(SectionDensityContext);
  return <div className={bodyStyles({ density, className })}>{children}</div>;
}

function Row({ label, columns = 1, htmlFor, hint, error, disabled, layout = 'inline', labelWidth = '6rem', className, children }: SectionRowProps) {
  const width = typeof labelWidth === 'number' ? `${labelWidth}px` : labelWidth;
  const content = columns === 2 ? <div className="grid min-w-0 grid-cols-2 gap-1.5">{children}</div> : children;
  if (label === undefined) {
    return <div className={cn('min-w-0', className)}>{content}</div>;
  }
  return (
    <div style={{ '--section-label-w': width } as CSSProperties} className="min-w-0">
      <Field id={htmlFor} labelPlacement={layout === 'inline' ? 'inline' : 'top'} disabled={disabled} className={className}>
        <Field.Label className={cn(layout === 'inline' && 'w-(--section-label-w) truncate')}>{label}</Field.Label>
        {content}
        {error ? <Field.Error>{error}</Field.Error> : hint ? <Field.Hint>{hint}</Field.Hint> : null}
      </Field>
    </div>
  );
}

export const Section = Object.assign(Root, { Header, Actions, Body, Row });
