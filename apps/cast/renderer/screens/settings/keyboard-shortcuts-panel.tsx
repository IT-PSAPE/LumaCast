import { useMemo, useState, type ReactNode } from 'react';
import { MagnifyingGlass } from '@phosphor-icons/react';
import { Badge, TextField } from '@lumacast/ui';
import { castApi } from '@renderer/runtime/cast-gateway';
import { filterShortcutGroups, shortcutReference, type ShortcutGroup } from './keyboard-shortcut-reference';

function KeySequence({ keys }: { keys: string }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-x-1 gap-y-1">
      <span className="sr-only">{keys}</span>
      <span aria-hidden="true" className="inline-flex flex-wrap items-center gap-x-1 gap-y-1">
        {keys.split(' / ').map((chord, index) => (
          <span key={chord} className="inline-flex items-center gap-1">
            {index > 0 && <span className="text-caption text-tertiary">/</span>}
            <span className="inline-flex items-center gap-0.5">
              {chord.split('+').map((key, keyIndex) => (
                <span key={key} className="inline-flex items-center gap-0.5">
                  {keyIndex > 0 && <span className="text-caption text-tertiary">+</span>}
                  <kbd className="rounded-control border border-secondary bg-secondary px-1.5 py-0.5 font-sans text-caption font-medium text-primary">{key}</kbd>
                </span>
              ))}
            </span>
          </span>
        ))}
      </span>
    </span>
  );
}

function ShortcutGroupSection({ group }: { group: ShortcutGroup }) {
  return (
    <section aria-label={group.title} className="break-inside-avoid border-t border-primary pt-3">
      <header className="mb-2">
        <h3 className="text-label-sm font-semibold text-primary">{group.title}</h3>
        <p className="mt-0.5 text-caption text-tertiary">{group.scope}</p>
      </header>
      <dl className="divide-y divide-secondary">
        {group.rows.map(({ label, keys, live }) => (
          <div key={label} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 py-1.5 text-body-sm">
            <dt className="flex items-center gap-1.5 text-secondary">
              {label}
              {live && <Badge tone="warning" size="sm">Live</Badge>}
            </dt>
            <dd><KeySequence keys={keys} /></dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

export function KeyboardShortcutsPanel({ children }: { children?: ReactNode }) {
  const [query, setQuery] = useState('');
  const mac = castApi.platform === 'darwin';
  const groups = useMemo(() => shortcutReference(mac), [mac]);
  const visible = useMemo(() => filterShortcutGroups(groups, query), [groups, query]);

  return (
    <div className="flex flex-col gap-5">
      <h2 className="text-label-md font-semibold text-primary">Keyboard shortcuts</h2>
      {children}
      <section aria-label="In-app shortcuts" className="flex min-w-0 flex-col gap-3">
        <header className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-label-md font-semibold text-primary">In-app shortcuts</h2>
            <p className="mt-0.5 text-body-sm text-secondary">Live actions can change output or playback. Focused controls keep their own keys.</p>
          </div>
          <TextField
            type="search"
            size="sm"
            value={query}
            onValueChange={setQuery}
            placeholder="Filter shortcuts"
            aria-label="Filter shortcuts"
          >
            <span className="order-first flex shrink-0 items-center text-tertiary" aria-hidden="true">
              <MagnifyingGlass className="size-icon-sm" />
            </span>
          </TextField>
        </header>
        {visible.length ? (
          <div className="columns-[22rem] gap-6 [&>section]:mb-5">
            {visible.map((group) => <ShortcutGroupSection key={group.title} group={group} />)}
          </div>
        ) : (
          <p role="status" className="rounded-container border border-secondary bg-secondary p-3 text-body-sm text-secondary">No matching shortcuts.</p>
        )}
      </section>
    </div>
  );
}
