// Photos that are copied from a memory card.
import type { ImportAnswer } from '../../shared/photo-command';
import { plural } from '../../shared/text';

/** A card that waits for a yes. `problem` says why the folder was turned down when the copy was to begin. */
export interface CardSource { paths: readonly string[]; shootId?: string; photos: number; folder: string; problem?: string }

/** What became of a card, for the status bar. `safe` when nothing on it is still needed. */
export interface CardNote { text: string; safe: boolean }

/** Null for photos that stayed where they are, and for a copy that stopped: its own line says how far it got. */
export function cardNote({ copied, notCopied, otherFiles, already, unfinished, cancelled }: ImportAnswer): CardNote | null {
  if (copied === undefined || unfinished) return null;
  const only = (count: number, what: string) => `${what} ${count === 1 ? 'is' : 'are'} still only on the card.`;
  const here = already.length && `${already.length} ${already.length === 1 ? 'was' : 'were'} already here`;
  const done = !here ? `${plural(copied)} copied.` : copied ? `${plural(copied)} copied, ${here}.` : 'These photos are already here.';
  if (notCopied) return { text: `${done} ${only(notCopied, plural(notCopied, 'other', 'others'))}`, safe: false };
  // A card that was not read to its end may hold more than is known.
  if (cancelled || notCopied === undefined || otherFiles === undefined || !(copied || already.length)) return null;
  if (otherFiles) return { text: `${done} ${only(otherFiles, plural(otherFiles, 'other file'))}`, safe: false };
  return { text: `${done} The card can be emptied.`, safe: true };
}
