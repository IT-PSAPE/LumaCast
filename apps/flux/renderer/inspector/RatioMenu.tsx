import { Button, CaretDown, DropdownMenu, Popover, TextField, type MenuEntry } from '@lumacast/ui';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { RATIOS, readRatio, type Followed } from '../stage/crop-frame';
import { useSession } from '../state/context';
import { useFlux } from '../state/store';

/** The ratios a frame can follow. Own ones come after the usual ones and can be taken away again. */
export function RatioMenu({ now }: { now: Followed }) {
  const session = useSession();
  const own = useFlux((state) => state.prefs.ratios);
  const button = useRef<HTMLButtonElement>(null);
  const [adding, setAdding] = useState(false);
  // Read while the menu closes, before the form is there.
  const toForm = useRef(false);
  const row = (id: string, label = id): MenuEntry => ({
    id,
    label,
    checked: now.row === id,
    onSelect: () => session.setRatio(id),
    ...(own.includes(id) ? { onRemove: () => session.setPrefs({ ratios: own.filter((one) => one !== id) }) } : {}),
  });
  const entries: MenuEntry[] = [
    row('original', 'Original'),
    // It only says that the frame follows nothing, so there is nothing to choose.
    ...(now.row === 'custom' ? [{ id: 'custom', label: 'Custom', checked: true }] : []),
    { separator: true },
    ...RATIOS.map((ratio) => row(ratio)),
    ...(own.length ? [{ separator: true } as const, ...own.map((ratio) => row(ratio))] : []),
    { separator: true },
    {
      id: 'new',
      label: 'New ratio…',
      onSelect: () => {
        toForm.current = true;
        setAdding(true);
      },
    },
  ];
  return (
    <>
      <DropdownMenu
        label="Ratio"
        matchTriggerWidth
        className="max-h-(--available-height)"
        onOpenChange={(open) => {
          if (open) toForm.current = false;
        }}
        returnFocus={() => !toForm.current}
        entries={entries}
        trigger={
          <Button ref={button} size="lg" aria-label={`Ratio, ${now.name}`} className="min-w-0 flex-1 justify-between px-3">
            <span className="truncate">{now.name}</span>
            <CaretDown aria-hidden="true" className="size-icon-sm shrink-0 text-tertiary" />
          </Button>
        }
      />
      <Popover.Root anchor={button.current} open={adding} onOpenChange={setAdding}>
        <Popover.Content placement="bottom-start" className="w-(--anchor-width) p-3">
          <NewRatio
            onAdd={(ratio) => {
              if (!own.includes(ratio) && !RATIOS.some((one) => one === ratio)) session.setPrefs({ ratios: [...own, ratio] });
              session.setRatio(ratio);
              setAdding(false);
            }}
          />
        </Popover.Content>
      </Popover.Root>
    </>
  );
}

function NewRatio({ onAdd }: { onAdd: (ratio: string) => void }) {
  const first = useRef<HTMLInputElement>(null);
  useEffect(() => first.current?.focus(), []);
  const [width, setWidth] = useState('');
  const [height, setHeight] = useState('');
  const ratio = readRatio(width, height);
  function add(event: FormEvent) {
    event.preventDefault();
    if (ratio) onAdd(ratio);
  }
  const field = { autoComplete: 'off', maxLength: 7, className: 'min-w-0 flex-1', inputProps: { inputMode: 'decimal' } } as const;
  return (
    <form onSubmit={add} className="flex flex-col gap-3">
      <Popover.Title className="text-label-md">New ratio</Popover.Title>
      <div className="flex items-center gap-2">
        <TextField {...field} ref={first} aria-label="Width" placeholder="Width" value={width} onValueChange={setWidth} />
        <span aria-hidden="true" className="text-label-sm text-tertiary">
          :
        </span>
        <TextField {...field} aria-label="Height" placeholder="Height" value={height} onValueChange={setHeight} />
      </div>
      <Button type="submit" variant="primary" fullWidth disabled={!ratio}>
        Add
      </Button>
    </form>
  );
}
