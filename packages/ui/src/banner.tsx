import { Children, createContext, isValidElement, useContext, type MouseEventHandler, type ReactElement, type ReactNode } from 'react';
import { Button } from './button';
import { cn } from './cn';
import { cv } from './cv';
import { Message, MessagePart, ToneIcon, type MessageSize, type MessageTone } from './message';

export type BannerTone = MessageTone;

export interface BannerProps {
  tone?: BannerTone;
  children?: ReactNode;
  live?: 'polite' | 'assertive' | 'off';
  variant?: 'soft' | 'outline';
  size?: MessageSize;
  className?: string;
}

const bannerVariants = cv({
  base: 'w-full rounded-container text-primary',
  variants: {
    variant: { soft: null, outline: 'border bg-transparent' },
    tone: { info: null, success: null, warning: null, error: null },
    size: { sm: 'px-2 py-1.5', md: 'px-3 py-2.5' },
  },
  compoundVariants: [
    { variant: 'soft', tone: 'info', className: 'bg-brand-soft' },
    { variant: 'soft', tone: 'success', className: 'bg-success-soft' },
    { variant: 'soft', tone: 'warning', className: 'bg-warning-soft' },
    { variant: 'soft', tone: 'error', className: 'bg-error-soft' },
    { variant: 'outline', tone: 'info', className: 'border-brand' },
    { variant: 'outline', tone: 'success', className: 'border-success' },
    { variant: 'outline', tone: 'warning', className: 'border-warning' },
    { variant: 'outline', tone: 'error', className: 'border-error' },
  ],
  defaultVariants: { variant: 'soft', tone: 'info', size: 'md' },
});

interface BannerContextValue { tone: BannerTone; size: MessageSize }
const BannerContext = createContext<BannerContextValue>({ tone: 'info', size: 'md' });

function Icon({ children }: { children?: ReactNode }) {
  const { tone, size } = useContext(BannerContext);
  return <MessagePart.Icon tone={tone} size={size}>{children ?? <ToneIcon tone={tone} size={size} />}</MessagePart.Icon>;
}

function Content({ children }: { children?: ReactNode }) {
  return <MessagePart.Content>{children}</MessagePart.Content>;
}

function Title({ children }: { children?: ReactNode }) {
  const { size } = useContext(BannerContext);
  return <MessagePart.Title size={size}>{children}</MessagePart.Title>;
}

function Description({ children }: { children?: ReactNode }) {
  const { size } = useContext(BannerContext);
  return <MessagePart.Description size={size}>{children}</MessagePart.Description>;
}

function Actions({ children }: { children?: ReactNode }) {
  return <MessagePart.Actions>{children}</MessagePart.Actions>;
}

function Dismiss({ onClick, label = 'Dismiss' }: { onClick: MouseEventHandler<HTMLButtonElement>; label?: string }) {
  return <Button.Icon variant="ghost" size="sm" label={label} onClick={onClick}>
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true"><path d="m4 4 8 8M12 4l-8 8" /></svg>
  </Button.Icon>;
}

const composedParts = new Set([Icon, Content, Actions]);

function BannerRoot({ tone = 'info', children, live = tone === 'error' ? 'assertive' : 'polite', variant = 'soft', size = 'md', className }: BannerProps): ReactElement {
  const childList = Children.toArray(children);
  // Keep the simple text-only form convenient. Once a caller composes a region,
  // the caller owns the optional icon region too and can omit it entirely.
  const isComposed = childList.some((child) => isValidElement(child) && composedParts.has(child.type as typeof Icon));
  const messageChildren = isComposed
    ? childList
    : <><Icon /><Content>{children}</Content></>;

  return <div role={live === 'assertive' ? 'alert' : live === 'polite' ? 'status' : undefined}
    aria-live={live} aria-atomic={live === 'off' ? undefined : true}
    className={cn(bannerVariants({ tone, variant, size }), className)}>
    <BannerContext.Provider value={{ tone, size }}>
      <Message size={size}>{messageChildren}</Message>
    </BannerContext.Provider>
  </div>;
}

export const Banner = Object.assign(BannerRoot, { Icon, Content, Title, Description, Actions, Dismiss });
