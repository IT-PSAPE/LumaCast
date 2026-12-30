import { CheckCircle, Info, Warning, XCircle } from '@phosphor-icons/react';
import { X } from './icons';
import type { MouseEventHandler, ReactNode } from 'react';
import { Button } from './button';
import { cn } from './cn';
import { Label, Body } from './text';

export type MessageTone = 'info' | 'success' | 'warning' | 'error';
export type MessageSize = 'sm' | 'md';

const toneClass: Record<MessageTone, string> = {
  info: 'text-brand',
  success: 'text-success',
  warning: 'text-warning',
  error: 'text-error',
};

const toneGlyph = { info: Info, success: CheckCircle, warning: Warning, error: XCircle } as const;

/** Tone glyph shared by persistent Banners and transient Toasts. */
export function ToneIcon({ tone, size = 'md' }: { tone: MessageTone; size?: MessageSize }) {
  const Glyph = toneGlyph[tone];
  return (
    <Glyph aria-hidden="true" className={cn('shrink-0', size === 'sm' ? 'size-icon-md' : 'size-icon-lg', toneClass[tone])} />
  );
}

export interface MessageProps {
  size?: MessageSize;
  children?: ReactNode;
  className?: string;
}

/** Shared notification layout with a message row and an optional action footer. */
export function Message({ size = 'md', children, className }: MessageProps) {
  return (
    <div className={cn('grid w-full min-w-0 grid-cols-[auto_minmax(0,1fr)_auto] items-start', size === 'sm' ? 'gap-y-2' : 'gap-y-3', className)}>{children}</div>
  );
}

function Icon({ tone, size = 'md', children }: { tone: MessageTone; size?: MessageSize; children?: ReactNode }) {
  return <span className="col-start-1 row-start-1 me-2 mt-0.5 flex">
    {children ?? <ToneIcon tone={tone} size={size} />}
  </span>;
}

function Content({ children }: { children?: ReactNode }) {
  return <div className="col-start-2 row-start-1 flex min-w-0 select-text flex-col gap-0.5 wrap-anywhere">{children}</div>;
}

function Title({ size = 'md', children }: { size?: MessageSize; children?: ReactNode }) {
  const Part = size === 'sm' ? Label.sm : Label.md;
  return <Part tone="primary" className="whitespace-normal">{children}</Part>;
}

function Description({ size = 'md', children }: { size?: MessageSize; children?: ReactNode }) {
  const Part = size === 'sm' ? Body.sm : Body.md;
  return <Part tone="secondary" className="whitespace-pre-wrap break-words">{children}</Part>;
}

function Actions({ children }: { children?: ReactNode }) {
  return <div data-shortcuts-scope="ignore" className="col-start-2 col-end-4 row-start-2 flex min-w-0 flex-wrap items-center gap-1">
    {children}
  </div>;
}

function Dismiss({ onClick, label = 'Dismiss' }: { onClick: MouseEventHandler<HTMLButtonElement>; label?: string }) {
  return <Button.Icon variant="ghost" size="md" label={label} onClick={onClick}
    data-shortcuts-scope="ignore" className="col-start-3 row-start-1 ms-2">
    <X aria-hidden="true" className="size-icon-sm" />
  </Button.Icon>;
}

export const MessagePart = { Icon, Content, Title, Description, Actions, Dismiss };
