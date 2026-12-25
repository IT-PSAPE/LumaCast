import { Button, CaretDown, CaretRight, Checkbox, Field, Modal, SegmentedControl, Slider, TextField } from '@lumacast/ui';
import { FolderOpen } from '@phosphor-icons/react';
import { useState } from 'react';
import { lastPathPart, plural } from '../../shared/text';
import { useSession } from '../state/context';
import { folderProblem } from '../state/problem';
import { useFlux, useStore } from '../state/store';
import { counts, targets } from '../state/view';
import { EDGES, optionsOf, readChoices, saveChoices, sizeWords, useEstimate, type Choices } from './export-options';
import { FormRow } from './FormRow';
import { likelyScope, scopePhotos, type Scope } from './scope';

export function ExportDialog({ selected, onClose }: { selected: boolean; onClose: () => void }) {
  const session = useSession();
  const store = useStore();
  const [scope, setScope] = useState<Scope>(() => (selected ? 'selected' : likelyScope(store.get())));
  const [choices, setChoices] = useState(readChoices);
  const [more, setMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const picks = useFlux((state) => counts(state).picks);
  const none = useFlux((state) => !state.selected.length);
  const busy = useFlux((state) => state.jobs.some(({ status }) => status === 'queued' || status === 'running'));
  // Read at each change of the library; the lists are small enough.
  useFlux((state) => state.version);
  // Asked for from the photos themselves, it means exactly those.
  const photos = selected && scope === 'selected' ? targets(store.get()) : scopePhotos(store.get(), scope);
  const bytes = useEstimate(photos, choices);
  const change = (next: Partial<Choices>) => {
    setChoices((old) => ({ ...old, ...next }));
    setError(null);
  };
  const folderName = lastPathPart(choices.directory);

  async function chooseFolder(): Promise<string | null> {
    const directory = await window.lumaflux.chooseDirectory().catch(() => null);
    if (directory) change({ directory });
    return directory;
  }
  async function start() {
    const directory = choices.directory || (await chooseFolder());
    if (!directory) return;
    const final = { ...choices, directory };
    setStarting(true);
    try {
      await session.exportPhotos(
        optionsOf(final),
        photos.map(({ id }) => id),
      );
      saveChoices(final);
      onClose();
    } catch (problem) {
      setError(folderProblem(problem) ?? 'The export could not start.');
      setStarting(false);
    }
  }

  return (
    <Modal open onClose={onClose} size="sm">
      <Modal.Header>
        <Modal.Title>Export</Modal.Title>
      </Modal.Header>
      <Modal.Body className="flex flex-col gap-3 overflow-y-auto p-4">
        <FormRow label="Photos">
          <SegmentedControl fill label="Photos" value={scope} onValueChange={(value) => setScope(value as Scope)}>
            <SegmentedControl.Label value="picks" disabled={!picks}>
              Picks
            </SegmentedControl.Label>
            <SegmentedControl.Label value="selected" disabled={none}>
              Selected
            </SegmentedControl.Label>
            <SegmentedControl.Label value="all" title="Rejects stay out">
              All
            </SegmentedControl.Label>
          </SegmentedControl>
        </FormRow>
        <FormRow label="Size">
          <SegmentedControl fill label="Size" value={String(choices.edge)} onValueChange={(value) => change({ edge: Number(value) })}>
            {EDGES.map(([edge, name, hint]) => (
              <SegmentedControl.Label key={edge} value={String(edge)} title={hint}>
                {name}
              </SegmentedControl.Label>
            ))}
          </SegmentedControl>
        </FormRow>
        <FormRow label="Format">
          <SegmentedControl
            fill
            label="Format"
            value={choices.format}
            onValueChange={(value) => change({ format: value as Choices['format'] })}
          >
            <SegmentedControl.Label value="jpeg">JPEG</SegmentedControl.Label>
            <SegmentedControl.Label value="webp">WebP</SegmentedControl.Label>
            <SegmentedControl.Label value="png">PNG</SegmentedControl.Label>
          </SegmentedControl>
        </FormRow>
        <FormRow label="Quality">
          <Slider
            aria-label="Quality"
            min={40}
            max={100}
            step={1}
            value={choices.quality}
            disabled={choices.format === 'png'}
            onValueChange={(quality) => change({ quality })}
          >
            <Slider.Value>{choices.format === 'png' ? 'Lossless' : choices.quality}</Slider.Value>
          </Slider>
        </FormRow>
        <FormRow label="Folder">
          <Button
            fullWidth
            className="justify-start"
            title={choices.directory || undefined}
            label={folderName ? `Folder: ${folderName}` : 'Choose a folder'}
            onClick={() => void chooseFolder()}
          >
            <FolderOpen className="size-button-glyph shrink-0" />
            <span className="min-w-0 truncate">{folderName ?? 'Choose…'}</span>
          </Button>
        </FormRow>
        <button
          type="button"
          aria-expanded={more}
          onClick={() => setMore(!more)}
          className="-mx-4 flex h-9 cursor-pointer items-center justify-between border-t border-secondary px-4 pt-2 text-label-md text-secondary outline-none hover:text-primary focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus-ring"
        >
          More options{more ? <CaretDown className="size-icon-sm" /> : <CaretRight className="size-icon-sm" />}
        </button>
        {more ? (
          <>
            <FormRow label="Suffix">
              <TextField
                aria-label="Suffix for the file names"
                className="w-full"
                placeholder="_web"
                value={choices.suffix}
                maxLength={40}
                commitOn="change"
                onValueChange={(suffix) => change({ suffix })}
              />
            </FormRow>
            <FormRow label="Finish">
              <Checkbox label="Sharpen for this size" checked={choices.sharpen} onCheckedChange={(sharpen) => change({ sharpen })} />
            </FormRow>
          </>
        ) : null}
        {error ? (
          <Field invalid>
            <Field.Error>{error}</Field.Error>
          </Field>
        ) : null}
      </Modal.Body>
      <Modal.Footer>
        <span role="status" className="mr-auto text-body-md tabular-nums text-secondary">
          {photos.length && bytes !== null ? `${EDGES.find(([edge]) => edge === choices.edge)![2]}, about ${sizeWords(bytes)}` : ''}
        </span>
        <Button onClick={onClose}>Cancel</Button>
        <Button
          variant="primary"
          loading={starting}
          disabled={!photos.length || busy}
          title={busy ? 'Another export is still running' : undefined}
          onClick={() => void start()}
        >
          Export {plural(photos.length)}
        </Button>
      </Modal.Footer>
    </Modal>
  );
}
