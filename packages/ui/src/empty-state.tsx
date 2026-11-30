import type { HTMLAttributes } from 'react';
import { cn } from './cn';
import { cv } from './cv';
import { Label, Paragraph } from './text';

const rootStyles = cv({
  base: 'flex flex-1 flex-col items-center justify-center gap-2 p-4 text-center',
  variants: {
    // `dropzone` outlines the empty region so it reads as a target for dropped files.
    variant: { plain: '', dropzone: 'rounded-container border border-dashed border-primary' },
    fill: { true: 'size-full min-h-0 min-w-0 justify-center-safe overflow-y-auto *:shrink-0', false: '' },
  },
  defaultVariants: { variant: 'plain', fill: false },
});

export interface EmptyStateRootProps extends HTMLAttributes<HTMLDivElement> {
  variant?: 'plain' | 'dropzone';
  /** Fills a bounded content area so the message centers across the entire pane. */
  fill?: boolean;
}

function Root({ variant, fill, className, ...props }: EmptyStateRootProps) {
  return (
    <div className={rootStyles({ variant, fill, className })} {...props} />
  );
}

function Icon({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div className={cn('text-tertiary', className)} {...props} />
  );
}

function Title({ className, ...props }: HTMLAttributes<HTMLSpanElement>) {
  return (
    <Label.sm tone="secondary" weight="strong" className={cn('max-w-empty-state-copy whitespace-normal text-center wrap-anywhere', className)} {...props} />
  );
}

function Description({ className, ...props }: HTMLAttributes<HTMLParagraphElement>) {
  return (
    <Paragraph.sm tone="muted" className={cn('max-w-empty-state-copy text-center wrap-anywhere', className)} {...props} />
  );
}

function Action({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div className={cn('mt-1 flex flex-wrap items-center justify-center gap-2', className)} {...props} />
  );
}

export const EmptyState = { Root, Icon, Title, Description, Action };
