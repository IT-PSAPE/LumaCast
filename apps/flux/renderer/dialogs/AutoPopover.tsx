import { cropShapes, defaultAutoSettings, looks, type AutoSettings, type CropShape } from '@lumacast/photo-model';
import { Body, Button, Checkbox, Popover, SegmentedControl, Select } from '@lumacast/ui';
import { MagicWand } from '@phosphor-icons/react';
import { useState } from 'react';
import { plural } from '../../shared/text';
import { useSession } from '../state/context';
import { useFlux, useStore } from '../state/store';
import { shootPhotos } from '../state/view';

/** What to do to every photo of the shoot. The choices stay with the shoot, and an assistant reads them too. */
export function AutoPopover() {
  const store = useStore();
  const open = useFlux((state) => state.autoOpen);
  const busy = useFlux((state) => state.auto?.status === 'running');
  const empty = useFlux((state) => !shootPhotos(state).length);
  const shoot = useFlux((state) => state.shoot);
  return (
    <Popover open={open} onOpenChange={(autoOpen) => store.set({ autoOpen })}>
      <Popover.Trigger
        render={
          <Button disabled={empty || busy} pressed={open}>
            <MagicWand className="size-button-glyph" />
            Auto
          </Button>
        }
      />
      <Popover.Content placement="bottom-end" className="max-h-none w-80 max-w-none p-4">
        {open && shoot ? <AutoForm key={shoot} shootId={shoot} /> : null}
      </Popover.Content>
    </Popover>
  );
}

function AutoForm({ shootId }: { shootId: string }) {
  const session = useSession();
  const store = useStore();
  const several = useFlux((state) => state.selected.length > 1);
  const all = useFlux(shootPhotos);
  const selected = useFlux((state) => state.selected);
  const [settings, setSettings] = useState<AutoSettings>(() => {
    const saved = store.get().shoots.find(({ id }) => id === shootId)?.auto ?? defaultAutoSettings();
    // Someone who has begun to choose goes on by hand, unless they ask for it.
    return { ...saved, pick: saved.pick && !shootPhotos(store.get()).some(({ flag }) => flag) };
  });
  const [scope, setScope] = useState<'all' | 'selected'>(several ? 'selected' : 'all');
  const [redo, setRedo] = useState(false);
  const change = (next: Partial<AutoSettings>) => {
    const whole = { ...settings, ...next };
    setSettings(whole);
    session.saveAuto(shootId, whole);
  };
  const ids = scope === 'selected' && several ? selected : all.map(({ id }) => id);
  const nothing = !settings.pick && !settings.light && !settings.straighten && !settings.crop && !settings.look;
  const row = 'flex h-7 items-center justify-between gap-3';
  return (
    <div className="flex flex-col gap-3">
      <Popover.Title className="text-label-md">Auto</Popover.Title>
      <SegmentedControl
        fill
        label="Photos"
        value={several ? scope : 'all'}
        onValueChange={(value) => setScope(value as 'all' | 'selected')}
      >
        <SegmentedControl.Label value="all">All photos</SegmentedControl.Label>
        <SegmentedControl.Label value="selected" disabled={!several}>
          Selected
        </SegmentedControl.Label>
      </SegmentedControl>
      <div className="flex flex-col gap-1">
        <div className={row}>
          <Checkbox label="Pick and reject" checked={settings.pick} onCheckedChange={(pick) => change({ pick })} />
        </div>
        <Body.sm tone="muted" className="-mt-1 mb-1 pl-5.5">
          Picks one of each set of near-identical shots, rejects blurred and badly exposed ones. Your own flags stay.
        </Body.sm>
        <div className={row}>
          <Checkbox label="Light and color" checked={settings.light} onCheckedChange={(light) => change({ light })} />
        </div>
        <div className={row}>
          <Checkbox label="Straighten" checked={settings.straighten} onCheckedChange={(straighten) => change({ straighten })} />
        </div>
        <div className={row}>
          <Checkbox label="Crop to people" checked={settings.crop} onCheckedChange={(crop) => change({ crop })} />
          <Select
            aria-label="Crop shape"
            className="w-28 shrink-0"
            disabled={!settings.crop}
            value={settings.cropShape}
            onValueChange={(cropShape: CropShape) => change({ cropShape })}
          >
            {cropShapes.map(([id, label]) => (
              <Select.Option key={id} value={id}>
                {label}
              </Select.Option>
            ))}
          </Select>
        </div>
        <div className={row}>
          <Checkbox
            label="Look"
            checked={settings.look !== null}
            onCheckedChange={(on) => change({ look: on ? { id: looks[0]!.id, amount: 100 } : null })}
          />
          <Select
            aria-label="Which look"
            className="w-28 shrink-0"
            disabled={!settings.look}
            value={settings.look?.id ?? looks[0]!.id}
            onValueChange={(id: string) => change({ look: { id, amount: settings.look?.amount ?? 100 } })}
          >
            {looks.map(({ id, name }) => (
              <Select.Option key={id} value={id}>
                {name}
              </Select.Option>
            ))}
          </Select>
        </div>
      </div>
      <Checkbox label="Replace edits made by hand" checked={redo} onCheckedChange={setRedo} />
      <Button variant="primary" fullWidth disabled={nothing || !ids.length} onClick={() => void session.runAuto(settings, ids, redo)}>
        Run on {plural(ids.length)}
      </Button>
    </div>
  );
}
