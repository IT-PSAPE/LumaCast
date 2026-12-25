import type { LensProfile as Profile } from '@lumacast/photo-model';
import { Button, CaretDown, Checkbox, Label, ListRow, Popover, Spinner, TextField } from '@lumacast/ui';
import { useEffect, useRef, useState } from 'react';
import type { LensChoice } from '../../shared/photo-command';
import { useSession } from '../state/context';
import { useFlux } from '../state/store';
import { activePhoto, activeRecipe } from '../state/view';
import { useField } from './use-edits';

export function LensProfile() {
  const profile = useFlux((state) => activeRecipe(state)?.lensProfile ?? null);
  const id = useFlux((state) => activePhoto(state)?.id);
  const on = useField('lensProfileOn');
  const [open, setOpen] = useState(false);
  return (
    <>
      <Checkbox
        label="Lens profile"
        disabled={!profile}
        checked={profile !== null && on.value === true}
        indeterminate={on.value === null}
        onCheckedChange={on.onCommit}
      />
      <Popover open={open} onOpenChange={setOpen}>
        <Popover.Trigger
          render={
            <Button fullWidth className="justify-between" title={profile?.name}>
              <span className="min-w-0 truncate">{profile?.name ?? 'Choose a lens'}</span>
              <CaretDown className="size-icon-sm shrink-0 text-tertiary" />
            </Button>
          }
        />
        <Popover.Content placement="bottom-end" className="w-75 p-2">
          {open && id ? <Lenses photo={id} onDone={() => setOpen(false)} /> : null}
        </Popover.Content>
      </Popover>
    </>
  );
}

function Lenses({ photo, onDone }: { photo: string; onDone: () => void }) {
  const session = useSession();
  const api = window.lumaflux;
  const [query, setQuery] = useState('');
  const [lenses, setLenses] = useState<LensChoice[] | null>(null);
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    field.current?.focus();
  }, []);
  useEffect(() => {
    let stopped = false;
    const timer = window.setTimeout(
      () =>
        void api
          .command('list_lenses', { id: photo, query })
          .then((found) => {
            if (!stopped) setLenses(found);
          })
          .catch(() => {
            if (!stopped) setLenses([]);
          }),
      120,
    );
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [api, photo, query]);
  // A profile belongs to one camera, lens and focal length, so it goes to the open photo only.
  async function use(find: Promise<{ profile: Profile | null }>) {
    onDone();
    try {
      const { profile } = await find;
      if (profile) await session.edit({ lensProfile: profile, lensProfileOn: true }, [photo]);
      else session.notify({ title: 'No profile for this lens', description: 'Choose one from the list.' });
    } catch (error) {
      session.fail('Could not read the lens')(error);
    }
  }
  return (
    <div className="flex flex-col gap-1">
      <TextField
        type="search"
        ref={field}
        aria-label="Find a lens"
        placeholder="Find a lens"
        value={query}
        commitOn="change"
        onValueChange={setQuery}
      />
      <div className="max-h-60 overflow-y-auto">
        <ListRow density="compact" onClick={() => void use(api.command('get_lens_match', { id: photo }))}>
          <ListRow.Content>
            <Label.sm className="truncate">Match from the file</Label.sm>
          </ListRow.Content>
        </ListRow>
        {lenses?.map((lens) => (
          <ListRow
            key={lens.id}
            density="compact"
            title={lens.name}
            onClick={() => void use(api.command('get_lens_profile', { id: photo, lensId: lens.id }))}
          >
            <ListRow.Content>
              <Label.sm className="truncate">{lens.name}</Label.sm>
            </ListRow.Content>
          </ListRow>
        ))}
        {lenses ? (
          lenses.length ? null : (
            <Label.sm tone="muted" className="block p-2">
              No lens found
            </Label.sm>
          )
        ) : (
          <Spinner size="md" className="m-2" />
        )}
      </div>
    </div>
  );
}
