import { createContext, useContext, type ReactNode } from 'react';
import { DotsThree } from '@phosphor-icons/react';
import { Badge, Button, DropdownMenu, Label, cn, type MenuEntry, type StatusTone } from '@lumacast/ui';

export type ChannelState = 'ready' | 'connecting' | 'live' | 'paused' | 'failed' | 'disconnected';

const STATE_BADGE: Record<ChannelState, { label: string; tone: StatusTone } | null> = {
  ready: null,
  connecting: { label: 'Connecting', tone: 'warning' },
  live: { label: 'Live', tone: 'error' },
  paused: { label: 'Paused', tone: 'warning' },
  failed: { label: 'Failed', tone: 'error' },
  disconnected: { label: 'Not connected', tone: 'neutral' },
};

const ChannelCardContext = createContext<ChannelState>('ready');

export interface ChannelCardRootProps {
  state: ChannelState;
  /** Accessible name of the card; defaults to the header's name when omitted by the caller. */
  'aria-label'?: string;
  className?: string;
  children: ReactNode;
}

/**
 * One output as a card: header (icon, name, status badge, menu), a target select with its action buttons, and one
 * line of detail. Presentational: the caller owns state, the select and the actions.
 */
function Root({ state, className, children, ...rest }: ChannelCardRootProps) {
  return (
    <ChannelCardContext.Provider value={state}>
      <section
        {...rest}
        data-state={state}
        aria-busy={state === 'connecting' || undefined}
        className={cn('grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-1 gap-y-1.5 rounded-container border border-secondary bg-secondary p-2', className)}
      >
        {children}
      </section>
    </ChannelCardContext.Provider>
  );
}

export interface ChannelCardHeaderProps {
  icon: ReactNode;
  name: string;
  /** Badge text, for example `Live 00:42:13`. Defaults to the state's own word; `ready` shows none. */
  status?: ReactNode;
  /** Badge tone; defaults by state (live red, connecting and paused amber, failed red). */
  statusTone?: StatusTone;
  menu?: MenuEntry[];
}

function Header({ icon, name, status, statusTone, menu }: ChannelCardHeaderProps) {
  const state = useContext(ChannelCardContext);
  const preset = STATE_BADGE[state];
  const badgeText = status ?? preset?.label;
  const tone = statusTone ?? preset?.tone ?? 'neutral';
  return (
    <div className="col-span-2 flex min-w-0 items-center gap-2">
      <span aria-hidden="true" className="flex size-icon-sm shrink-0 items-center justify-center text-secondary [&>img]:size-icon-sm [&>svg]:size-icon-sm">{icon}</span>
      <Label.xs tone="primary" weight="strong" className="flex-1">{name}</Label.xs>
      {badgeText ? <Badge tone={tone}>{badgeText}</Badge> : null}
      {menu && menu.length > 0
        ? <DropdownMenu trigger={<Button.Icon variant="ghost" size="xs" label={`${name} actions`}><DotsThree weight="bold" /></Button.Icon>} entries={menu} align="end" />
        : null}
    </div>
  );
}

export interface ChannelCardTargetProps {
  /** A control: a Select, a field or a Connect button. */
  children?: ReactNode;
  /** Plain text for a target that cannot be changed here; drawn like the select. */
  value?: string;
}

function Target({ children, value }: ChannelCardTargetProps) {
  const fixed = value !== undefined;
  return (
    <div className="col-start-1 min-w-0 [&>*]:w-full">
      {fixed
        ? <div className="flex min-h-control-md items-center rounded-control bg-tertiary px-3 py-1.5"><Label.xs tone="secondary">{value}</Label.xs></div>
        : children}
    </div>
  );
}

/** Icon buttons after the select: play, stop, pause, save. */
function Actions({ children }: { children: ReactNode }) {
  return <div className="col-start-2 flex shrink-0 items-center gap-1">{children}</div>;
}

export interface ChannelCardDetailProps {
  /** `error` draws the text in the error tone and announces it. */
  tone?: 'default' | 'error';
  children: ReactNode;
}

function Detail({ tone = 'default', children }: ChannelCardDetailProps) {
  return (
    <p
      role={tone === 'error' ? 'alert' : undefined}
      className={cn('col-span-2 min-w-0 label-xs', tone === 'error' ? 'text-error' : 'text-tertiary')}
    >
      {children}
    </p>
  );
}

export const ChannelCard = { Root, Header, Target, Actions, Detail };
