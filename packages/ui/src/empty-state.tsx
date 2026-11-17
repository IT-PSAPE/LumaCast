import type { HTMLAttributes } from 'react';
import { cn } from './cn';
import { Label, Paragraph } from './text';

function Root({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div className={cn('flex flex-1 flex-col items-center justify-center gap-2 p-4 text-center', className)} {...props} />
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
