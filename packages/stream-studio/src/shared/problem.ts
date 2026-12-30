import { dismissToast, toast, type ToastAction } from '@lumacast/ui';

const IPC_WRAPPER = /Error invoking remote method '[^']*':\s*(?:[A-Za-z]*Error:\s*)?/g;

/** Titles for messages that start with more than a card or a notification's title can hold. */
const SHORT_TITLES: ReadonlyArray<readonly [RegExp, string, string?]> = [
  [/^This YouTube channel is not enabled for live streaming/, 'YouTube channel not eligible for streaming', 'YouTube needs a verified channel with no live streaming restrictions in the past 90 days.'],
  [/^This channel already has as many live streams as YouTube allows/, 'Too many live streams on this channel'],
];

export interface Problem {
  /** What happened, short enough for a channel card. */
  title: string;
  /** Why, or what to do about it. */
  description?: string;
  /** The page on the web that settles it. */
  link?: { label: string; url: string };
}

/** Splits a failure message into what happened and the rest, and adds the page that helps where there is one. */
export function describeProblem(message: string): Problem {
  const text = message.replace(IPC_WRAPPER, '').replace(/ENOSPC: [^,.]*(?:, \w+)?(?: '[^']*')?\.?/, 'The disk is full. Free some space, then try again.').trim();
  const [, first = text, rest] = /^(.+?)(?:: |[.!?]\s+)(.+)$/s.exec(text) ?? [];
  const [, shortTitle, explanation] = SHORT_TITLES.find(([pattern]) => pattern.test(text)) ?? [];
  const link = /YouTube.*eligib/i.test(text) ? { label: 'Check Eligibility', url: 'https://www.youtube.com/features' }
    : /YouTube Studio/.test(text) ? { label: 'Open YouTube Studio', url: 'https://studio.youtube.com/' } : undefined;
  return { title: shortTitle ?? first.replace(/\.$/, ''), description: explanation ?? rest, link };
}

/** The provider no longer accepts the sign-in. */
export function asksToReconnect(message: string): boolean {
  return /\breconnect\b/i.test(message);
}

export interface ProblemOptions {
  openExternal?: (url: string) => Promise<void>;
  /** What this starts takes the notification back, so an attempt that is refused leaves it. */
  onRetry?: () => void;
  /** Offered in place of Retry when the message asks to sign in again. */
  onReconnect?: () => void;
  /** It may leave by itself unless there is something only the operator can do about it. */
  passing?: boolean;
  /** Offered when nothing else is, such as opening the part of a recording that was saved. */
  actions?: { action: ToastAction; secondaryAction?: ToastAction };
}

/** One notification per `id`: a later failure of the same thing replaces it, and `dismissToast(id)` takes it back. */
export function showProblem(id: string, message: string, { openExternal, onRetry, onReconnect, passing = false, actions }: ProblemOptions = {}): void {
  const { title, description, link } = describeProblem(message);
  const reconnect = onReconnect !== undefined && asksToReconnect(message);
  const answer: ToastAction | undefined = reconnect ? { label: 'Reconnect', onClick: onReconnect, keepsOpen: true } : onRetry && { label: 'Retry', onClick: onRetry, keepsOpen: true };
  const page: ToastAction | undefined = link && openExternal && {
    label: link.label,
    keepsOpen: true,
    onClick: () => void openExternal(link.url).catch(() => toast({ title: 'The page could not be opened', description: link.url, tone: 'error' })),
  };
  toast({
    id, title, description, tone: 'error', duration: passing && !link && !reconnect ? 8000 : null,
    action: answer ?? page, secondaryAction: answer && page,
    ...(!answer && !page ? actions : undefined),
  });
}

export { dismissToast as dismissProblem };
