import { Children, isValidElement, useId, type HTMLAttributes, type ReactElement, type ReactNode } from 'react';
import { cn } from './cn';
import { cv } from './cv';
import { ResizeHandle } from './resize-handle';

// Left destination rail with a pinned footer and optional composed resize handle.
//
// Layout: the root is a fixed-width column that never scrolls. Everything
// except `Footer` is collected into one body that scrolls, and `Footer` stays
// pinned under it (the same slot-extraction ListRow uses for Actions), so
// callers list Nav, Group and Footer in any order without wiring layout.
//
// Resizing reuses ResizeHandle in scalar mode on the trailing edge. It is
// absolutely positioned over the border so it takes no layout width.
//
// Landmarks: the root is an `<aside>`; `Nav` is a named `<nav>`. `Group` is a
// labelled section whose label is a real heading, quiet and sentence case (no
// all-caps eyebrow).

const rootStyles = cv({
  base: 'relative flex min-h-[min(100%,var(--size-sidebar-min-height))] w-sidebar-default min-w-sidebar-min max-w-sidebar-max shrink-0 flex-col border-r border-primary bg-secondary text-primary',
});

const bodyStyles = cv({
  // flex-1 + min-h-0: a flex child defaults to min-height:auto and would grow
  // to its content instead of shrinking and scrolling inside the column.
  base: 'flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-y-auto p-2',
});

const footerStyles = cv({
  base: 'shrink-0 border-t border-secondary p-2',
});

export interface SidebarProps extends Omit<HTMLAttributes<HTMLElement>, 'children'> {
  children: ReactNode;
  /** Width in pixels, held between the sidebar min (160) and max (400) tokens. Default is the sidebar default token (220). */
  width?: number;
}

export interface SidebarNavProps extends HTMLAttributes<HTMLElement> {
  children: ReactNode;
  /** Accessible name of the landmark. Default "Destinations". */
  'aria-label'?: string;
}

export interface SidebarGroupProps extends Omit<HTMLAttributes<HTMLElement>, 'title'> {
  children: ReactNode;
  /** Heading text. */
  label: ReactNode;
}

export interface SidebarFooterProps extends HTMLAttributes<HTMLDivElement> {
  children: ReactNode;
}

function Root({ children, width, className, style, ...rest }: SidebarProps) {
  const body: ReactNode[] = [];
  const footer: ReactNode[] = [];
  let resizeHandle: ReactElement | undefined;
  for (const child of Children.toArray(children)) {
    if (isValidElement(child) && child.type === Footer) footer.push(child);
    else if (isValidElement(child) && child.type === ResizeHandle) resizeHandle = child;
    else body.push(child);
  }

  return (
    <aside {...rest} style={width === undefined ? style : { ...style, width }} className={cn(rootStyles(), className)}>
      <div className={bodyStyles()}>{body}</div>
      {footer}
      {resizeHandle ? (
        <div className="absolute inset-y-0 -right-px flex">
          {resizeHandle}
        </div>
      ) : null}
    </aside>
  );
}

function Nav({ children, 'aria-label': ariaLabel = 'Destinations', className, ...rest }: SidebarNavProps) {
  return (
    <nav {...rest} aria-label={ariaLabel} className={cn('flex flex-col gap-1', className)}>
      {children}
    </nav>
  );
}

// No `count` — see the note on Panel.HeaderContent.
function Group({ children, label, className, ...rest }: SidebarGroupProps) {
  const headingId = useId();
  return (
    <section {...rest} aria-labelledby={headingId} className={cn('flex flex-col gap-1', className)}>
      <h2 id={headingId} className="min-w-0 truncate px-2 text-label-sm text-tertiary">{label}</h2>
      {children}
    </section>
  );
}

function Footer({ children, className, ...rest }: SidebarFooterProps) {
  return (
    <div {...rest} className={cn(footerStyles(), className)}>
      {children}
    </div>
  );
}

export const Sidebar = Object.assign(Root, { Nav, Group, Footer });
