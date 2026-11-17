import type { ReactNode } from 'react';
import { cn } from './cn';
import { Label, Paragraph } from './text';

export type MessageTone = 'info' | 'success' | 'warning' | 'error';
export type MessageSize = 'sm' | 'md';

const toneClass: Record<MessageTone, string> = {
  info: 'text-brand',
  success: 'text-success',
  warning: 'text-warning',
  error: 'text-error',
};

/** Tone glyph shared by persistent Banners and transient Toasts. */
export function ToneIcon({ tone, size = 'md' }: { tone: MessageTone; size?: MessageSize }) {
  return (
    <svg viewBox="0 0 24 24" className={cn('shrink-0', size === 'sm' ? 'size-4' : 'size-5', toneClass[tone])}
      fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {tone === 'info' ? <><circle cx="12" cy="12" r="9.5" /><path d="M12 11v5M12 7.5h.01" /></> : null}
      {tone === 'success' ? <><circle cx="12" cy="12" r="9.5" /><path d="m8 12.2 2.6 2.6 5.6-6" /></> : null}
      {tone === 'warning' ? <><path d="M10.3 3.8 2.7 17a2 2 0 0 0 1.7 3h15.2a2 2 0 0 0 1.7-3L13.7 3.8a2 2 0 0 0-3.4 0Z" /><path d="M12 9v4M12 16.5h.01" /></> : null}
      {tone === 'error' ? <><circle cx="12" cy="12" r="9.5" /><path d="m9 9 6 6m0-6-6 6" /></> : null}
    </svg>
  );
}

export interface MessageProps {
  size?: MessageSize;
  children?: ReactNode;
  className?: string;
}

/** Shared message row. Containers such as Banner and Toast own their surfaces. */
export function Message({ size = 'md', children, className }: MessageProps) {
  return (
    <div className={cn('flex w-full min-w-0 items-start', size === 'sm' ? 'gap-2' : 'gap-3', className)}>{children}</div>
  );
}

function Icon({ tone, size = 'md', children }: { tone: MessageTone; size?: MessageSize; children?: ReactNode }) {
  return <span className="mt-0.5 flex shrink-0">{children ?? <ToneIcon tone={tone} size={size} />}</span>;
}

function Content({ children }: { children?: ReactNode }) {
  return <div className="flex min-w-0 flex-1 flex-col gap-0.5 self-center">{children}</div>;
}

function Title({ size = 'md', children }: { size?: MessageSize; children?: ReactNode }) {
  const Part = size === 'sm' ? Label.xs : Label.sm;
  return <Part tone="primary" className="whitespace-normal">{children}</Part>;
}

function Description({ size = 'md', children }: { size?: MessageSize; children?: ReactNode }) {
  const Part = size === 'sm' ? Paragraph.xs : Paragraph.sm;
  return <Part tone="secondary" className="whitespace-pre-wrap break-words">{children}</Part>;
}

function Actions({ children }: { children?: ReactNode }) {
  return <div className="ml-auto flex shrink-0 items-center self-center gap-1">{children}</div>;
}

export const MessagePart = { Icon, Content, Title, Description, Actions };
