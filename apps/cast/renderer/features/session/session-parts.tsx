import type { ReactNode } from 'react';
import { cn } from '@lumacast/ui';

/** What tells two people with one name apart, and which of them is reading. */
const NAME_ENDING = /(?: \(\d+\))?(?: \(you\))?$/;

/**
 * A name and what is said about them. Only the name shortens, with all of it in the tooltip: the words after it, and
 * the ending that tells two people apart, always show.
 */
export function NamedLine({ name, after, className }: { name: string; after?: string; className?: string }) {
  const ending = NAME_ENDING.exec(name)?.[0] ?? '';
  return (
    <span className={cn('flex min-w-0 max-w-full', className)}>
      <span className="truncate" title={name}>{name.slice(0, name.length - ending.length)}</span>
      {ending || after ? <span className="shrink-0 whitespace-pre">{`${ending}${after ?? ''}`}</span> : null}
    </span>
  );
}

/** One titled part of the pop-over. */
export function SessionSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="flex flex-col gap-3 p-3">
      <h3 className="text-label-sm text-secondary">{title}</h3>
      {children}
    </section>
  );
}

/** A name and an optional line under it. */
export function SessionRowText({ name, detail }: { name: string; detail?: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-1 flex-col">
      <NamedLine name={name} className="text-label-md text-primary" />
      {detail ? <div className="min-w-0 text-body-sm text-tertiary">{detail}</div> : null}
    </div>
  );
}

/** A name, an optional line under it, and the row's controls at the end. `label` names a row that says more than the name. */
export function SessionRow({ name, label = name, detail, children }: { name: string; label?: string; detail?: ReactNode; children?: ReactNode }) {
  return (
    <div role="group" aria-label={label} className="flex min-h-9 items-center gap-3">
      <SessionRowText name={name} detail={detail} />
      {children ? <div className="flex shrink-0 items-center gap-2">{children}</div> : null}
    </div>
  );
}

function SessionError({ message }: { message: string | null }) {
  if (!message) return null;
  return <p role="alert" className="min-w-0 flex-1 text-body-sm text-error wrap-anywhere">{message}</p>;
}

/** The last thing the pop-over offers, with why it did not work beside it. */
export function SessionFooter({ error, children }: { error: string | null; children: ReactNode }) {
  return (
    <footer className="flex items-center justify-end gap-3 px-3 py-2">
      <SessionError message={error} />
      {children}
    </footer>
  );
}
