import type { HTMLAttributes } from 'react';
import { cn } from './cn';
import { Label, Paragraph } from './text';

interface EmptyStateRootProps extends HTMLAttributes<HTMLDivElement> {
  /** Fills a bounded content area so the message centers across the entire pane. */
  fill?: boolean;
}

function Root({ fill, className, ...props }: EmptyStateRootProps) {
  return (
    <div className={cn(
      'flex flex-1 flex-col items-center justify-center gap-2 p-4 text-center',
      fill && 'size-full min-h-0 min-w-0 justify-center-safe overflow-y-auto *:shrink-0',
      className,
    )} {...props} />
  );
}

function Icon({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div className={cn('text-tertiary', className)} {...props} />
  );
}

function Title({ className, ...props }: HTMLAttributes<HTMLSpanElement>) {
  return (
    <Label.sm tone="secondary" weight="strong" className={cn('max-w-[16rem] whitespace-normal text-center', className)} {...props} />
  );
}

function Description({ className, ...props }: HTMLAttributes<HTMLParagraphElement>) {
  return (
    <Paragraph.sm tone="muted" className={cn('max-w-[16rem] text-center', className)} {...props} />
  );
}

function Action({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div className={cn('mt-1 flex items-center gap-2', className)} {...props} />
  );
}

export const EmptyState = { Root, Icon, Title, Description, Action };
