import { SHORTCUT_GROUPS } from './shortcut-list';

export function ShortcutsPage() {
  return (
    <div className="columns-[17rem] gap-8">
      {SHORTCUT_GROUPS.map(({ title, rows }) => (
        <section key={title} aria-label={title} className="mb-6 break-inside-avoid">
          <h3 className="pb-1 text-label-sm font-semibold text-primary">{title}</h3>
          <dl className="divide-y divide-secondary border-t border-primary">
            {rows.map(([label, ...keys]) => (
              <div key={label} className="flex min-h-7 items-center justify-between gap-3 text-body-sm">
                <dt className="text-secondary">{label}</dt>
                <dd className="flex shrink-0 items-center gap-1">
                  {keys.map((key) => (
                    <kbd
                      key={key}
                      className="rounded-control border border-secondary bg-secondary px-1.5 py-0.5 font-sans text-caption font-medium text-primary"
                    >
                      {key}
                    </kbd>
                  ))}
                </dd>
              </div>
            ))}
          </dl>
        </section>
      ))}
    </div>
  );
}
