import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactElement } from 'react';
import { createPortal } from 'react-dom';
import { cn } from './cn';
import { cv } from './cv';
import { useOverlayContainer, useToastZIndex } from './overlay';
import { Button, type ButtonVariant } from './button';
import { Message, MessagePart } from './message';

export type ToastTone = 'info' | 'success' | 'warning' | 'error';

export interface ToastAction {
  label: string;
  onClick: () => void;
  /** For something that helps without settling it, such as opening a page: the toast stays. */
  keepsOpen?: boolean;
}

export interface ToastOptions {
  title?: string;
  description?: string;
  tone?: ToastTone;
  /**
   * Milliseconds; `null` stays until it is dismissed or acted on, and keeps every other toast there too. Default 5000,
   * except errors, which default to `null`.
   */
  duration?: number | null;
  action?: ToastAction;
  /** The other answer to a question, before `action`, which then stands out. */
  secondaryAction?: ToastAction;
  /** An existing id replaces that toast in place instead of stacking a duplicate. */
  id?: string;
}

export interface ToasterProps {
  position?: 'top-right' | 'top-center' | 'bottom-right' | 'bottom-center';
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
const EXIT_MS = 300;
/** The front toast and two behind it. */
const MAX_VISIBLE = 3;
/** How far each toast behind sticks out, how much narrower it is, and the gap once the pile is spread out. */
const PEEK_PX = 12;
const SHRINK = 0.08;
const GAP_PX = 8;

// Module-level store, oldest first: `toast()` works from anywhere, and
// `useSyncExternalStore` keeps `Toaster` in step.
let entries: readonly ToastEntry[] = [];
let sequence = 0;
let mountedToasters = 0;
let warnedNoToaster = false;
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

/** Makes room for the newest toast. One that waits for an answer is never dropped: it moves out of sight and comes back. */
function makeRoom(list: readonly ToastEntry[]): readonly ToastEntry[] {
  const live = list.filter((entry) => !entry.closing);
  const dropped = new Set(live.slice(0, -1).filter((entry) => entry.duration !== null).slice(0, Math.max(0, live.length - MAX_VISIBLE)));
  return dropped.size === 0 ? list : list.map((entry) => (dropped.has(entry) ? { ...entry, closing: true } : entry));
}

function isDevelopment(): boolean {
  return typeof process !== 'undefined' && process.env?.NODE_ENV !== 'production';
}

/** Works from anywhere; components can take it from `useToast`. */
export function toast(options: ToastOptions): string {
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
  // Progress is updated where it lies. Anything else is news, and comes to the front to be seen.
  const inPlace = existing && !existing.closing && (tone === 'info' || entries.at(-1) === existing);
  commit(inPlace ? entries.map((item) => (item === existing ? entry : item)) : makeRoom([...entries.filter((item) => item !== existing), entry]));
  return id;
}

function removeToast(id: string): void {
  if (entries.some((entry) => entry.id === id)) commit(entries.filter((entry) => entry.id !== id));
}

export function dismissToast(id: string): void {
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
  return { toast, dismiss: dismissToast, dismissAll: dismissAllToasts };
}

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

const toastClass = cv({
  base: [
    'pointer-events-auto absolute inset-x-0 overflow-hidden rounded-container border bg-primary text-secondary shadow-lg',
    'motion-safe:transition-[opacity,transform,height] motion-safe:duration-(--motion-duration-slow) motion-safe:ease-(--motion-ease-standard)',
  ],
  variants: {
    tone: {
      info: 'border-primary',
      success: 'border-success-border',
      warning: 'border-warning-border',
      error: 'border-error-border',
    },
    edge: { top: 'top-0 origin-top', bottom: 'bottom-0 origin-bottom' },
  },
  defaultVariants: { tone: 'info', edge: 'bottom' },
});

function ToastButton({ id, action, variant }: { id: string; action: ToastAction; variant?: ButtonVariant }): ReactElement {
  return (
    <Button variant={variant} size="md" className="h-auto min-h-control-sm max-w-full whitespace-normal wrap-anywhere" onClick={() => {
      // First, so that a toast the action raises under the same id stays.
      if (!action.keepsOpen) dismissToast(id);
      action.onClick();
    }}>{action.label}</Button>
  );
}

interface ToastItemProps {
  entry: ToastEntry;
  edge: 'top' | 'bottom';
  /** Its place in the pile. The front one is 0. One that is leaving keeps the place it had. */
  index: number;
  zIndex: number;
  /** Spread out, so every toast shows its whole message. */
  expanded: boolean;
  /** Distance from the edge once spread out. */
  offset: number;
  /** Zero until it is measured. */
  height: number;
  frontHeight: number;
  /** Nothing leaves by itself. */
  held: boolean;
  onHeight: (id: string, height: number) => void;
}

function ToastItem({ entry, edge, index, zIndex, expanded, offset, height, frontHeight, held, onHeight }: ToastItemProps): ReactElement {
  const [entered, setEntered] = useState(false);
  const contentRef = useRef<HTMLDivElement>(null);
  const remainingRef = useRef<number | null>(entry.duration);
  const { id, duration, revision, closing } = entry;

  useEffect(() => {
    if (prefersReducedMotion()) {
      setEntered(true);
      return undefined;
    }
    const frame = requestAnimationFrame(() => setEntered(true));
    return () => cancelAnimationFrame(frame);
  }, []);

  useLayoutEffect(() => {
    const content = contentRef.current;
    if (!content) return undefined;
    const measure = () => onHeight(id, content.offsetHeight);
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(content);
    return () => observer.disconnect();
  }, [id, onHeight]);

  // A replace (new revision) restarts the full duration.
  useEffect(() => { remainingRef.current = duration; }, [duration, revision]);

  useEffect(() => {
    if (closing || held || duration === null) return undefined;
    const remaining = remainingRef.current ?? duration;
    const startedAt = Date.now();
    const timer = setTimeout(() => dismissToast(id), remaining);
    return () => {
      clearTimeout(timer);
      remainingRef.current = Math.max(0, remaining - (Date.now() - startedAt));
    };
  }, [id, duration, revision, closing, held]);

  useEffect(() => {
    if (!closing) return undefined;
    const timer = setTimeout(() => removeToast(id), prefersReducedMotion() ? 0 : EXIT_MS);
    return () => clearTimeout(timer);
  }, [id, closing]);

  // Only errors interrupt a screen reader; info, success and warning are polite (matches Banner).
  const urgent = entry.tone === 'error';
  const inSight = index < MAX_VISIBLE;
  const covered = index > 0 && !expanded;
  const scale = covered ? 1 - index * SHRINK : 1;
  const away = edge === 'bottom' ? -1 : 1;
  // Scaling keeps the outer edge in place, so the far edge has to be brought back out to stick out by `PEEK_PX`.
  const shift = covered ? index * PEEK_PX + frontHeight * (1 - scale) : offset;
  const style: CSSProperties = {
    zIndex,
    height: (covered ? frontHeight : height) || undefined,
    opacity: entered && !closing && inSight ? 1 : 0,
    transform: entered ? `translateY(${away * shift}px) scale(${scale})` : `translateY(${-away * PEEK_PX}px)`,
  };

  return (
    <div
      role={urgent ? 'alert' : 'status'}
      aria-live={urgent ? 'assertive' : 'polite'}
      aria-atomic="true"
      className={toastClass({ tone: entry.tone, edge })}
      style={style}
      inert={covered || closing || !inSight}
    >
      <div ref={contentRef} className={cn('px-3 py-2.5 motion-safe:transition-opacity motion-safe:duration-(--motion-duration-base)', covered && 'opacity-0')}>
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
    </div>
  );
}

const positionClass: Record<NonNullable<ToasterProps['position']>, string> = {
  'top-right': 'top-4 right-4',
  'top-center': 'top-4 left-1/2 -translate-x-1/2',
  'bottom-right': 'bottom-4 right-4',
  'bottom-center': 'bottom-4 left-1/2 -translate-x-1/2',
};

/** A click leaves focus on the button it pressed; only the keyboard's focus keeps the pile spread out. */
function hasKeyboardFocus(region: HTMLElement | null): boolean {
  const focused = region?.ownerDocument.activeElement;
  return Boolean(focused && region?.contains(focused) && !focused.closest('[inert]') && focused.matches(':focus-visible'));
}

/**
 * Notifications as a pile: the newest in front and up to two behind it. Pointing at the pile, or moving the keyboard's
 * focus into it, spreads it out. While one of them stays until it is dismissed, none leaves by itself.
 */
export function Toaster({ position = 'bottom-right', className }: ToasterProps): ReactElement {
  const list = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const container = useOverlayContainer();
  const regionRef = useRef<HTMLElement>(null);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [heights, setHeights] = useState<ReadonlyMap<string, number>>(() => new Map());
  const onHeight = useCallback((id: string, height: number) => {
    setHeights((current) => (current.get(id) === height ? current : new Map(current).set(id, height)));
  }, []);

  useEffect(() => {
    mountedToasters += 1;
    return () => {
      mountedToasters -= 1;
    };
  }, []);

  const live = list.filter((entry) => !entry.closing);
  const empty = live.length === 0;
  const expanded = !empty && (hovered || focused);

  // Dismissing takes the focused button away without a blur event. The focus goes on to the next toast.
  useEffect(() => {
    if (!focused || hasKeyboardFocus(regionRef.current)) return;
    const next = regionRef.current?.querySelector<HTMLElement>('[role]:not([inert]) button');
    if (next) next.focus();
    else setFocused(false);
  }, [focused, list]);
  // Nor does the pointer leave an empty region.
  useEffect(() => { if (empty) setHovered(false); }, [empty]);
  useEffect(() => {
    setHeights((current) => {
      const kept = [...current].filter(([id]) => list.some((entry) => entry.id === id));
      return kept.length === current.size ? current : new Map(kept);
    });
  }, [list]);

  // Above every open overlay (scale owned by overlay.tsx).
  const zIndex = useToastZIndex();
  const edge = position.startsWith('top') ? 'top' : 'bottom';
  const held = expanded || live.some((entry) => entry.duration === null);
  const heightOf = (entry: ToastEntry | undefined) => (entry && heights.get(entry.id)) ?? 0;
  const newestFirst = [...list].reverse();
  const front = newestFirst.find((entry) => !entry.closing) ?? newestFirst[0];
  const shown = live.slice(-MAX_VISIBLE);
  const spread = shown.reduce((sum, entry) => sum + heightOf(entry) + GAP_PX, -GAP_PX);
  const pile = heightOf(front) + (shown.length - 1) * PEEK_PX;

  let index = 0;
  let offset = 0;
  const region = (
    <section
      ref={regionRef}
      aria-label="Notifications"
      // The region is exactly as large as the pile, so the gaps do not count as leaving it and nothing beside it is blocked.
      style={{ zIndex, height: empty ? 0 : expanded ? spread : pile }}
      className={cn('fixed isolate w-80 max-w-[calc(100vw-var(--space-8))]', empty ? 'pointer-events-none' : 'pointer-events-auto', positionClass[position], className)}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocus={() => setFocused(hasKeyboardFocus(regionRef.current))}
      onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false); }}
    >
      {newestFirst.map((entry, order) => {
        const place = { index, offset, zIndex: -order };
        if (!entry.closing) {
          index += 1;
          offset += heightOf(entry) + GAP_PX;
        }
        return <ToastItem key={entry.id} entry={entry} edge={edge} {...place} expanded={expanded} height={heightOf(entry)} frontHeight={heightOf(front)} held={held} onHeight={onHeight} />;
      })}
    </section>
  );

  return container ? createPortal(region, container) : region;
}
