import type { AutoJob } from '@lumacast/photo-model';
import { Button, Check, Progress, StatusBar as Bar, X } from '@lumacast/ui';
import { Warning } from '@phosphor-icons/react';
import { useEffect, useRef, useState } from 'react';
import { AssistantButton } from '../assistant';
import { useSession } from '../state/context';
import { useFlux } from '../state/store';
import { counts, importProgress, shownPhotos } from '../state/view';

/** Which photo this is, then what is going on: work in progress, or what Auto did. */
export function StatusBar() {
  const session = useSession();
  const importing = useFlux(importProgress);
  const stopped = useFlux((state) => (importProgress(state) ? undefined : state.imports[0]));
  const auto = useFlux((state) => state.auto);
  const job = useFlux((state) => state.jobs.find(({ status }) => status === 'queued' || status === 'running'));
  const note = useFlux((state) => state.cardNote);
  const finished = useFinished(auto);
  const any = useFlux((state) => counts(state).all > 0);
  return (
    <Bar>
      <Bar.Start>
        <Position />
        {any && (importing || auto?.status === 'running' || job || stopped || note || finished) ? <Bar.Divider /> : null}
        {importing ? (
          <Work
            label={importing.copying ? 'Copying' : 'Importing'}
            done={importing.done}
            total={importing.total}
            onCancel={session.cancelImport}
          />
        ) : auto?.status === 'running' ? (
          <Work
            label={auto.phase === 'choosing' ? 'Choosing picks' : 'Auto'}
            done={auto.phase === 'choosing' ? auto.measured : auto.done}
            total={auto.total}
            onCancel={session.cancelAuto}
          />
        ) : job ? (
          <Work label="Exporting" done={job.done} total={job.total} onCancel={() => session.cancelExport(job.id)} />
        ) : stopped ? (
          <Bar.Item live className="tabular-nums" title={stopped.folder}>
            {stopped.diskFull ? 'Disk full, copying' : stopped.copying ? 'Copying' : 'Import'} stopped
            {stopped.total ? ` at ${stopped.done} of ${stopped.total}` : ''}
            <Button size="sm" onClick={() => session.continueImport(stopped.id)}>
              Continue
            </Button>
            <Button.Icon
              size="sm"
              variant="ghost"
              label="Leave the rest out"
              title="Leave the rest out"
              onClick={() => session.forgetImport(stopped.id)}
            >
              <X />
            </Button.Icon>
          </Bar.Item>
        ) : note ? (
          <Bar.Item live className="tabular-nums">
            {note.safe ? <Check className="size-icon-sm text-success" /> : <Warning className="size-icon-sm text-warning" />}
            {note.text}
            <Button.Icon size="sm" variant="ghost" label="Close" title="Close" onClick={session.closeCardNote}>
              <X />
            </Button.Icon>
          </Bar.Item>
        ) : finished ? (
          <Bar.Item live>
            <Check className="size-icon-sm text-success" />
            {autoWords(finished.job)}
            {finished.step ? (
              <Button size="sm" onClick={() => void session.travel('undo', finished.step ?? undefined)}>
                Undo
              </Button>
            ) : null}
          </Bar.Item>
        ) : null}
      </Bar.Start>
      <AssistantButton />
    </Bar>
  );
}

function Position() {
  const photos = useFlux(shownPhotos);
  const active = useFlux((state) => state.active);
  const selected = useFlux((state) => state.selected.length);
  const numbers = useFlux(counts);
  if (!numbers.all) return null;
  return (
    <>
      <Bar.Item className="tabular-nums">
        {numbers.picks.toLocaleString('en')} of {numbers.all.toLocaleString('en')} picked
      </Bar.Item>
      {photos.length ? (
        <>
          <Bar.Divider />
          <Bar.Item className="tabular-nums">
            {selected > 1
              ? `${selected.toLocaleString('en')} selected`
              : `Photo ${photos.findIndex(({ id }) => id === active) + 1} of ${photos.length.toLocaleString('en')}`}
          </Bar.Item>
        </>
      ) : null}
    </>
  );
}

function Work({ label, done, total, onCancel }: { label: string; done: number; total: number; onCancel: () => void }) {
  return (
    <>
      <Bar.Item className="tabular-nums">
        {label}
        {total ? ` ${Math.min(done, total)} of ${total}` : '…'}
      </Bar.Item>
      <Progress size="sm" label={label} className="w-32" value={total ? done : null} max={total || 1} />
      <Button size="sm" onClick={onCancel}>
        Cancel
      </Button>
    </>
  );
}

function autoWords({ picked, rejected, edited, skipped, failed, status }: AutoJob): string {
  const parts = [
    picked && `${picked} picked`,
    rejected && `${rejected} rejected`,
    edited && `${edited} edited`,
    skipped && `${skipped} not cropped`,
    failed && `${failed} failed`,
  ].filter(Boolean);
  return `Auto${status === 'cancelled' ? ' stopped' : ''}: ${parts.join(', ') || 'nothing to change'}`;
}

/** The result of a run seen in this window, until the next change in the library. */
function useFinished(auto: AutoJob | null): { job: AutoJob; step: string | null } | null {
  const step = useFlux((state) => state.history.step);
  const running = useRef<string | null>(null);
  const [shown, setShown] = useState<{ job: AutoJob; step: string | null } | null>(null);
  useEffect(() => {
    if (auto?.status === 'running') {
      running.current = auto.id;
      setShown(null);
    } else if (auto && running.current === auto.id) {
      running.current = null;
      setShown({ job: auto, step });
    }
  }, [auto, step]);
  return shown?.step === step ? shown : null;
}
