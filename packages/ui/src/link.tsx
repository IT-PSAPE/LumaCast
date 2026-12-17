import type { AnchorHTMLAttributes, ReactNode } from 'react';
import { cn } from './cn';

export interface LinkProps extends Omit<AnchorHTMLAttributes<HTMLAnchorElement>, 'children' | 'className'> {
  children?: ReactNode;
  label?: string;
  className?: string;
  disabled?: boolean;
}

export function Link({ children, label, className, disabled = false, tabIndex, onClick, href, role, ...props }: LinkProps) {
  const classes = cn('inline-flex items-center gap-1.5 text-label-sm text-brand hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring', disabled && 'pointer-events-none opacity-50', className);
  const content = children ?? label;

  if (disabled) {
    return (
      <a {...props} role={role ?? 'link'} aria-disabled="true" tabIndex={-1} className={classes}>
        {content}
      </a>
    );
  }

  return (
    <a
      {...props}
      href={href}
      role={role}
      tabIndex={tabIndex}
      onClick={onClick}
      className={classes}
    >
      {content}
    </a>
  );
}
