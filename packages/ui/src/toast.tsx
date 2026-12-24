import { useEffect, useRef, useState, useSyncExternalStore, type ReactElement } from 'react';
import { createPortal } from 'react-dom';
import { cn } from './cn';
import { cv } from './cv';
import { useOverlayContainer, useToastZIndex } from './overlay';
import { Button, type ButtonVariant } from './button';
import { Message, MessagePart } from './message';

export type ToastTone = 'info' | 'success' | 'warning' | 'error';

export interface ToastAction { label: string; onClick: () => void }

export interface ToastOptions {
  title?: string;
  description?: string;
  tone?: ToastTone;
  /** Milliseconds; `null` never auto-dismisses. Default 5000, except errors, which default to `null`. */
  duration?: number | null;
  action?: ToastAction;
  /** The other answer to a question, before `action`, which then stands out. */
  secondaryAction?: ToastAction;
  /** An existing id replaces that toast in place instead of stacking a duplicate. */
  id?: string;
}

export interface ToasterProps {
  position?: 'top-right' | 'top-center' | 'bottom-right' | 'bottom-center';
  max?: number;
  className?: string;
}

interface ToastEntry {
  id: string;
  title?: string;
  description?: string;
  tone: ToastTone;
  duration: number | null;
  action?: ToastAction;
  secondaryAction?: ToastAction;
  /** Bumped on every replace so the dismiss timer restarts. */
  revision: number;
  closing: boolean;
}

const DEFAULT_DURATION = 5000;
const EXIT_MS = 160;

// Module-level store: `toast()` works from anywhere, and `useSyncExternalStore`
// keeps `Toaster` in step. `max` is applied by the mounted Toaster.
let entries: readonly ToastEntry[] = [];
let sequence = 0;
let mountedToasters = 0;
let warnedNoToaster = false;
let maxVisible = 4;
const listeners = new Set<() => void>();

function commit(next: readonly ToastEntry[]): void {
  entries = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): readonly ToastEntry[] {
  return entries;
}

function capEntries(list: readonly ToastEntry[]): readonly ToastEntry[] {
  const live = list.filter((entry) => !entry.closing);
  const excess = live.length - maxVisible;
  if (excess <= 0) return list;
  const dropped = new Set(live.slice(0, excess).map((entry) => entry.id));
  return list.filter((entry) => !dropped.has(entry.id));
}

function isDevelopment(): boolean {
  return typeof process !== 'undefined' && process.env?.NODE_ENV !== 'production';
}

function pushToast(options: ToastOptions): string {
  if (mountedToasters === 0 && !warnedNoToaster && isDevelopment()) {
    warnedNoToaster = true;
    console.warn('[ui] toast() called but no <Toaster /> is mounted; the toast will not be shown until one is.');
  }
  const tone = options.tone ?? 'info';
  const id = options.id ?? `toast-${(sequence += 1)}`;
  const existing = entries.find((entry) => entry.id === id);
  const entry: ToastEntry = {
    id,
    title: options.title,
    description: options.description,
    tone,
    duration: options.duration !== undefined ? options.duration : tone === 'error' ? null : DEFAULT_DURATION,
    action: options.action,
    secondaryAction: options.secondaryAction,
    revision: (existing?.revision ?? 0) + 1,
    closing: false,
  };
  commit(capEntries(existing ? entries.map((item) => (item.id === id ? entry : item)) : [...entries, entry]));
  return id;
}

function removeToast(id: string): void {
  if (entries.some((entry) => entry.id === id)) commit(entries.filter((entry) => entry.id !== id));
}

function dismissToast(id: string): void {
  if (!entries.some((entry) => entry.id === id && !entry.closing)) return;
  commit(entries.map((entry) => (entry.id === id ? { ...entry, closing: true } : entry)));
}

function dismissAllToasts(): void {
  if (entries.length === 0) return;
  commit(entries.map((entry) => (entry.closing ? entry : { ...entry, closing: true })));
}

export function useToast(): {
  toast: (options: ToastOptions) => string;
  dismiss: (id: string) => void;
  dismissAll: () => void;
} {
  return { toast: pushToast, dismiss: dismissToast, dismissAll: dismissAllToasts };
}

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

const toastClass = cv({
  base: [
    'pointer-events-auto rounded-container border bg-primary px-3 py-2.5 text-secondary shadow-lg',
    'motion-safe:transition-[opacity,transform] motion-safe:duration-(--motion-duration-fast) motion-safe:ease-out',
  ],
  variants: {
    tone: {
      info: 'border-primary',
      success: 'border-success-border',
      warning: 'border-warning-border',
      error: 'border-error-border',
    },
    shown: {
      true: 'translate-y-0 opacity-100',
      false: 'translate-y-1 opacity-0',
    },
  },
  defaultVariants: { tone: 'info', shown: 'false' },
});

function ToastButton({ id, action, variant }: { id: string; action: ToastAction; variant?: ButtonVariant }): ReactElement {
  return (
    <Button variant={variant} size="md" className="h-auto min-h-control-sm max-w-full whitespace-normal wrap-anywhere" onClick={() => {
      action.onClick();
      dismissToast(id);
    }}>{action.label}</Button>
  );
}

function ToastItem({ entry }: { entry: ToastEntry }): ReactElement {
  const [shown, setShown] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [hasFocus, setHasFocus] = useState(false);
  const paused = hovered || hasFocus;
  const rootRef = useRef<HTMLDivElement>(null);
  const remainingRef = useRef<number | null>(entry.duration);
  const { id, duration, revision, closing } = entry;

  useEffect(() => {
    if (prefersReducedMotion()) {
      setShown(true);
      return undefined;
    }
    const frame = requestAnimationFrame(() => setShown(true));
    return () => cancelAnimationFrame(frame);
  }, []);

  // A replace (new revision) restarts the full duration.
  useEffect(() => {
    remainingRef.current = duration;
    const root = rootRef.current;
    setHasFocus(Boolean(root?.contains(root.ownerDocument.activeElement)));
  }, [duration, revision]);

  useEffect(() => {
    if (closing || paused || duration === null) return undefined;
    const remaining = remainingRef.current ?? duration;
    const startedAt = Date.now();
    const timer = setTimeout(() => dismissToast(id), remaining);
    return () => {
      clearTimeout(timer);
      remainingRef.current = Math.max(0, remaining - (Date.now() - startedAt));
    };
  }, [id, duration, revision, closing, paused]);

  useEffect(() => {
    if (!closing) return undefined;
    const timer = setTimeout(() => removeToast(id), prefersReducedMotion() ? 0 : EXIT_MS);
    return () => clearTimeout(timer);
  }, [id, closing]);

  // Only errors interrupt a screen reader; info, success and warning are polite (matches Banner).
  const urgent = entry.tone === 'error';

  return (
    <div
      ref={rootRef}
      role={urgent ? 'alert' : 'status'}
      aria-live={urgent ? 'assertive' : 'polite'}
      aria-atomic="true"
      className={toastClass({ tone: entry.tone, shown: shown && !closing })}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocus={() => setHasFocus(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setHasFocus(false);
      }}
    >
      <Message>
        <MessagePart.Icon tone={entry.tone} />
        <MessagePart.Content>
          {entry.title ? <MessagePart.Title>{entry.title}</MessagePart.Title> : null}
          {entry.description ? <MessagePart.Description>{entry.description}</MessagePart.Description> : null}
        </MessagePart.Content>
        <MessagePart.Dismiss onClick={() => dismissToast(id)} />
        {entry.action ? <MessagePart.Actions>
          {entry.secondaryAction ? <ToastButton id={id} action={entry.secondaryAction} /> : null}
          <ToastButton id={id} action={entry.action} variant={entry.secondaryAction ? 'primary' : 'default'} />
        </MessagePart.Actions> : null}
      </Message>
    </div>
  );
}

const positionClass: Record<NonNullable<ToasterProps['position']>, string> = {
  'top-right': 'top-4 right-4 flex-col-reverse',
  'top-center': 'top-4 left-1/2 -translate-x-1/2 flex-col-reverse',
  'bottom-right': 'bottom-4 right-4 flex-col',
  'bottom-center': 'bottom-4 left-1/2 -translate-x-1/2 flex-col',
};

export function Toaster({ position = 'bottom-right', max = 4, className }: ToasterProps): ReactElement {
  const list = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const container = useOverlayContainer();

  useEffect(() => {
    mountedToasters += 1;
    return () => {
      mountedToasters -= 1;
    };
  }, []);

  useEffect(() => {
    maxVisible = Math.max(1, max);
    commit(capEntries(entries));
  }, [max]);

  // Above every open overlay (scale owned by overlay.tsx).
  const zIndex = useToastZIndex();

  const region = (
    <section
      aria-label="Notifications"
      style={{ zIndex }}
      className={cn(
        'pointer-events-none fixed flex w-80 max-w-[calc(100vw-var(--space-8))] gap-2',
        positionClass[position],
        className,
      )}
    >
      {list.map((entry) => (
        <ToastItem key={entry.id} entry={entry} />
      ))}
    </section>
  );

  return container ? createPortal(region, container) : region;
}
