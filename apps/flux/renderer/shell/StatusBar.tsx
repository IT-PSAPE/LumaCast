import type { AutoJob, ExportJob, ImportJob } from '@lumacast/photo-model';
import { Button, Check, Progress, StatusBar as Bar, X } from '@lumacast/ui';
import { Warning } from '@phosphor-icons/react';
import { useEffect, useRef, useState } from 'react';
import { plural } from '../../shared/text';
import { AssistantButton } from '../assistant';
import { useSession } from '../state/context';
import type { CardNote } from '../state/card';
import { exportProblem } from '../state/problem';
import { useFlux } from '../state/store';
import { counts, importProgress, shownPhotos } from '../state/view';

/** Which photo this is, then what is going on: work in progress, or what it came to. */
export function StatusBar() {
  const session = useSession();
  const importing = useFlux(importProgress);
  const auto = useFlux((state) => state.auto);
  const job = useFlux((state) => state.jobs.find(({ status }) => status === 'queued' || status === 'running'));
  const result = useResult(auto);
  const any = useFlux((state) => counts(state).all > 0);
  return (
    <Bar>
      <Bar.Start>
        <Position />
        {any && (importing || auto?.status === 'running' || job || result) ? <Bar.Divider /> : null}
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
        ) : result ? (
          <ResultLine {...result} />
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

type Result =
  | { kind: 'import'; key: string; stopped: ImportJob }
  | { kind: 'card'; key: string; note: CardNote }
  | { kind: 'export'; key: string; job: ExportJob }
  | { kind: 'auto'; key: string; job: AutoJob; step: string | null; onClose: () => void };

/** The newest result. The ones before it come back when it is closed or no longer true: a card that can be emptied is still that after Auto. */
function useResult(auto: AutoJob | null): Result | undefined {
  const imports = useFlux((state) => state.imports);
  const note = useFlux((state) => state.cardNote);
  const jobs = useFlux((state) => state.jobs);
  const putAway = useFlux((state) => state.exportsPutAway);
  const finished = useFinished(auto);
  const results: Result[] = imports
    .filter(({ running }) => !running)
    .map((stopped) => ({ kind: 'import', key: `import ${stopped.id}`, stopped }));
  if (note) results.push({ kind: 'card', key: 'card', note });
  // Newest first there, and last here.
  for (const job of [...jobs].reverse()) if (job.canRetry && !putAway.includes(job.id)) results.push({ kind: 'export', key: `export ${job.id}`, job });
  if (finished) results.push({ kind: 'auto', key: `auto ${finished.job.id}`, ...finished });
  // In the order they came.
  const [order, setOrder] = useState<readonly string[]>([]);
  const next = [
    ...order.filter((key) => results.some((one) => one.key === key)),
    ...results.map(({ key }) => key).filter((key) => !order.includes(key)),
  ];
  if (next.join() !== order.join()) setOrder(next);
  return results.find(({ key }) => key === next.at(-1));
}

function ResultLine(result: Result) {
  const session = useSession();
  if (result.kind === 'import') {
    const { id, folder, diskFull, copying, total, done } = result.stopped;
    return (
      <Bar.Item live className="tabular-nums" title={folder}>
        {diskFull ? 'Disk full, copying' : copying ? 'Copying' : 'Import'} stopped
        {total ? ` at ${done} of ${total}` : ''}
        <Button size="sm" onClick={() => session.continueImport(id)}>
          Continue
        </Button>
        <PutAway label="Leave the rest out" onClick={() => session.forgetImport(id)} />
      </Bar.Item>
    );
  }
  if (result.kind === 'card') {
    const { safe, text } = result.note;
    return (
      <Bar.Item live className="tabular-nums">
        {safe ? <Check className="size-icon-sm text-success" /> : <Warning className="size-icon-sm text-warning" />}
        {text}
        <PutAway label="Close" onClick={session.closeCardNote} />
      </Bar.Item>
    );
  }
  if (result.kind === 'export') {
    const { id, errors } = result.job;
    return (
      <Bar.Item live className="tabular-nums" title={exportProblem(result.job)}>
        <Warning className="size-icon-sm text-warning" />
        {plural(errors.length)} not exported
        <Button size="sm" onClick={() => void session.retryExport(id)}>
          Try again
        </Button>
        <PutAway label="Close" onClick={() => session.putExportAway(id)} />
      </Bar.Item>
    );
  }
  const { job, step, onClose } = result;
  return (
    <Bar.Item live>
      <Check className="size-icon-sm text-success" />
      {autoWords(job)}
      {step ? (
        <Button size="sm" onClick={() => void session.travel('undo', step)}>
          Undo
        </Button>
      ) : null}
      <PutAway label="Close" onClick={onClose} />
    </Bar.Item>
  );
}

function PutAway({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <Button.Icon size="sm" variant="ghost" label={label} title={label} onClick={onClick}>
      <X />
    </Button.Icon>
  );
}

/** The result of a run seen in this window, until the next change in the library. */
function useFinished(auto: AutoJob | null): { job: AutoJob; step: string | null; onClose: () => void } | null {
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
  return shown?.step === step ? { ...shown, onClose: () => setShown(null) } : null;
}
