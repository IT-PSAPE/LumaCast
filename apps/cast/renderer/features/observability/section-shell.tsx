import type { ReactNode } from 'react';

export function SectionShell({ title, subtitle, children }: {
  title: string;
  /** Only when the figures could be taken for something else. */
  subtitle?: string;
  children: ReactNode;
}) {
  return (
    <section className="flex flex-col gap-3 border-b border-primary pb-5 last:border-b-0 last:pb-0">
      <header className="flex flex-col gap-0.5">
        <h2 className="text-label-sm font-semibold text-primary">{title}</h2>
        {subtitle ? <p className="text-body-sm text-tertiary">{subtitle}</p> : null}
      </header>
      {children}
    </section>
  );
}
