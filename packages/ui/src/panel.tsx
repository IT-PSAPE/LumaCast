import { createContext, useContext, type HTMLAttributes, type ReactNode } from 'react';
import { cn } from './cn';
import { cv } from './cv';
import { Label } from './text';

type PanelVariant = 'plain' | 'bordered' | 'raised';
type PanelDensity = 'compact' | 'comfortable';

const rootStyles = cv({
  base: 'flex min-h-0 w-full min-w-0 flex-col overflow-hidden text-primary',
  variants: {
    fill: { true: 'h-full', false: '' },
    variant: {
      plain: 'bg-primary',
      bordered: 'border border-secondary bg-primary',
      raised: 'rounded-container border border-secondary bg-secondary',
    },
    // A rule on one inline edge, for panels that sit beside a neighbour in a split.
    divider: { none: '', start: 'border-s border-secondary', end: 'border-e border-secondary' },
  },
  defaultVariants: { variant: 'plain', fill: true, divider: 'none' },
});

const headerStyles = cv({
  base: 'flex shrink-0 items-center justify-between gap-2 px-3',
  variants: {
    density: { compact: '', comfortable: '' },
    height: { fixed: '', auto: 'py-1.5' },
    divided: { true: 'border-b border-secondary', false: '' },
  },
  compoundVariants: [
    { density: 'compact', height: 'fixed', class: 'h-8' },
    { density: 'comfortable', height: 'fixed', class: 'h-10' },
    { density: 'compact', height: 'auto', class: 'min-h-8' },
    { density: 'comfortable', height: 'auto', class: 'min-h-10' },
  ],
  defaultVariants: { density: 'comfortable', height: 'fixed', divided: true },
});

const subheaderStyles = cv({
  base: 'flex shrink-0 items-center justify-between gap-2 px-3',
  variants: {
    density: { compact: 'h-7', comfortable: 'h-9' },
    divided: { true: 'border-b border-secondary', false: '' },
  },
  defaultVariants: { density: 'comfortable', divided: true },
});

const footerStyles = cv({
  base: 'flex shrink-0 items-center gap-2 border-t border-secondary px-3',
  variants: {
    density: { compact: 'min-h-8', comfortable: 'min-h-10' },
  },
  defaultVariants: { density: 'comfortable' },
});

const bodyStyles = cv({
  // flex-1 + min-h-0: a flex child defaults to min-height:auto and would grow
  // to its content instead of shrinking and scrolling inside the column.
  base: 'min-h-0 min-w-0 flex-1 overflow-hidden',
  variants: { padded: { true: 'p-3', false: '' } },
  defaultVariants: { padded: false },
});

const DensityContext = createContext<PanelDensity>('comfortable');

export interface PanelProps extends HTMLAttributes<HTMLElement> {
  children: ReactNode;
  variant?: PanelVariant;
  density?: PanelDensity;
  /** `false` sizes the panel to its content instead of filling its container. Default true. */
  fill?: boolean;
  /** Rule on the leading (`start`) or trailing (`end`) inline edge. Default `none`. */
  divider?: 'none' | 'start' | 'end';
}

export interface PanelHeaderProps extends HTMLAttributes<HTMLElement> {
  children: ReactNode;
  /** Bottom border. Default true. */
  divided?: boolean;
  /** `auto` grows with content (min height kept) for forms or tabs in the header. Default `fixed`. */
  height?: 'fixed' | 'auto';
}

export interface PanelHeaderContentProps extends HTMLAttributes<HTMLHeadingElement> {
  children: ReactNode;
}

export interface PanelHeaderActionsProps extends HTMLAttributes<HTMLDivElement> {
  children: ReactNode;
}

export interface PanelSubheaderProps extends HTMLAttributes<HTMLDivElement> {
  children: ReactNode;
  /** Bottom border. Default true. */
  divided?: boolean;
}

export interface PanelBodyProps extends HTMLAttributes<HTMLDivElement> {
  children?: ReactNode;
  padded?: boolean;
}

export interface PanelFooterProps extends HTMLAttributes<HTMLElement> {
  children: ReactNode;
}

function Root({ children, variant, fill, divider, density = 'comfortable', className, ...rest }: PanelProps) {
  return (
    <DensityContext.Provider value={density}>
      <section {...rest} className={cn(rootStyles({ variant, fill, divider }), className)}>
        {children}
      </section>
    </DensityContext.Provider>
  );
}

function Header({ children, divided, height, className, ...rest }: PanelHeaderProps) {
  const density = useContext(DensityContext);
  return (
    <header {...rest} className={cn(headerStyles({ density, height, divided }), className)}>
      {children}
    </header>
  );
}

// Deliberately no `count`. A count badge beside a title restates what the
// list underneath already shows, and once the prop exists it spreads: the
// soundboard ended up showing the same number four times on one screen. Name
// the thing; do not number it. A count that IS the payload — "Delete 12 cues",
// a search position, a selection summary — belongs at that call site, phrased
// as a sentence.
function HeaderContent({ children, className, ...rest }: PanelHeaderContentProps) {
  return (
    // Icon + Label parts compose with no caller classes: the icon takes the
    // Icon/sm size and never shrinks, the label truncates.
    <h2 {...rest} className={cn('flex min-w-0 items-center gap-2 text-primary [&>svg]:size-icon-sm [&>svg]:shrink-0 [&>[class*=label-]]:min-w-0 [&>[class*=label-]]:flex-1', className)}>
      {typeof children === 'string' || typeof children === 'number'
        ? <Label.sm tone="primary" className="min-w-0 flex-1">{children}</Label.sm>
        : children}
    </h2>
  );
}

function HeaderActions({ children, className, ...rest }: PanelHeaderActionsProps) {
  return (
    <div {...rest} className={cn('ml-auto flex shrink-0 items-center gap-1', className)}>
      {children}
    </div>
  );
}

function Subheader({ children, divided, className, ...rest }: PanelSubheaderProps) {
  const density = useContext(DensityContext);
  return (
    <div {...rest} className={cn(subheaderStyles({ density, divided }), className)}>
      {children}
    </div>
  );
}

function Body({ children, padded, className, ...rest }: PanelBodyProps) {
  return (
    <div {...rest} className={cn(bodyStyles({ padded }), className)}>
      {children}
    </div>
  );
}

function FooterRoot({ children, className, ...rest }: PanelFooterProps) {
  const density = useContext(DensityContext);
  return (
    <footer {...rest} className={cn(footerStyles({ density }), className)}>
      {children}
    </footer>
  );
}

export const Panel = Object.assign(Root, { Header, HeaderContent, HeaderActions, Subheader, Body, Footer: FooterRoot });
