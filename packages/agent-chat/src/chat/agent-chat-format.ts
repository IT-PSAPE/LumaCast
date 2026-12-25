import type { AgentCredentialStatus, AgentProviderId, AgentThreadSummary } from '@lumacast/agent-model';

/** Whether a message can be sent: a model is chosen and its provider is connected. */
export function isConfigured({ provider, model }: { provider: AgentProviderId | null; model: string | null }, statuses: readonly AgentCredentialStatus[]): boolean {
  return provider !== null && model !== null && statuses.some((status) => status.provider === provider && status.connection !== null);
}

export function formatCount(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
}

export function formatDuration(milliseconds: number): string {
  const totalSeconds = Math.max(1, Math.round(milliseconds / 1000));
  if (totalSeconds < 60) return `${totalSeconds}s`;
  return `${Math.floor(totalSeconds / 60)}m ${totalSeconds % 60}s`;
}

/** Whole days between two moments by the calendar, so 11 PM yesterday is "yesterday" at 1 AM. */
function daysAgo(date: Date, now: Date): number {
  const midnight = (value: Date) => new Date(value.getFullYear(), value.getMonth(), value.getDate()).getTime();
  return Math.round((midnight(now) - midnight(date)) / 86_400_000);
}

export type ThreadDay = 'Today' | 'Yesterday' | 'Earlier';

export function threadDay(iso: string, now = new Date()): ThreadDay {
  const days = daysAgo(new Date(iso), now);
  if (days <= 0) return 'Today';
  return days === 1 ? 'Yesterday' : 'Earlier';
}

/** When a chat was last used, as its row says it: a time for the last two days, a date before that. */
export function formatThreadTime(iso: string, { withDay = false, now = new Date() }: { withDay?: boolean; now?: Date } = {}): string {
  const date = new Date(iso);
  const day = threadDay(iso, now);
  if (day === 'Earlier') {
    return date.toLocaleDateString(undefined, {
      weekday: 'short', day: 'numeric', month: 'short',
      ...(date.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }),
    });
  }
  const time = date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  return withDay ? `${day}, ${time}` : time;
}

export function groupThreadsByDay(threads: readonly AgentThreadSummary[], now = new Date()): { day: ThreadDay; threads: AgentThreadSummary[] }[] {
  return (['Today', 'Yesterday', 'Earlier'] as const)
    .map((day) => ({ day, threads: threads.filter((thread) => threadDay(thread.updatedAt, now) === day) }))
    .filter((group) => group.threads.length > 0);
}
