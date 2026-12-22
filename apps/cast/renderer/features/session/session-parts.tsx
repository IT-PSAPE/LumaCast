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

/** One titled part of the dialog, on the dialog's own 16 px sides. */
export function SessionSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-4 px-4 py-4">
      <h3 className="text-label-md font-semibold text-primary">{title}</h3>
      <div className="flex flex-col gap-4">{children}</div>
    </section>
  );
}

/** A name, an optional line under it, and the row's controls at the end. `label` names a row that says more than the name. */
export function SessionRow({ name, label = name, detail, children }: { name: string; label?: string; detail?: ReactNode; children?: ReactNode }) {
  return (
    <div role="group" aria-label={label} className="flex items-center gap-3">
      <div className="flex min-w-0 flex-1 flex-col">
        <NamedLine name={name} className="text-label-md text-primary" />
        {detail ? <div className="text-body-sm text-tertiary">{detail}</div> : null}
      </div>
      {children ? <div className="flex shrink-0 items-center gap-2">{children}</div> : null}
    </div>
  );
}

export function SessionError({ message }: { message: string | null }) {
  if (!message) return null;
  return <p role="alert" className="px-4 pb-4 text-body-sm text-error wrap-anywhere">{message}</p>;
}
