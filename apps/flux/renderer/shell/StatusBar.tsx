import type { AutoJob } from '@lumacast/photo-model';
import { Button, Check, Progress, StatusBar as Bar } from '@lumacast/ui';
import { Sparkle } from '@phosphor-icons/react';
import { useEffect, useRef, useState } from 'react';
import { useSession } from '../state/context';
import { plural } from '../state/session';
import { useFlux, useStore } from '../state/store';
import { counts, shownPhotos } from '../state/view';

/** Which photo this is, then what is going on: work in progress, or what Auto did. */
export function StatusBar() {
  const store = useStore(), session = useSession();
  const importing = useFlux((state) => state.importing), auto = useFlux((state) => state.auto);
  const job = useFlux((state) => state.jobs.find(({ status }) => status === 'queued' || status === 'running'));
  const finished = useFinished(auto), any = useFlux((state) => counts(state).all > 0);
  return <Bar>
    <Bar.Start>
      <Position />
      {any && (importing || auto?.status === 'running' || job || finished) ? <Bar.Divider /> : null}
      {importing ? <Work label="Importing" {...importing} onCancel={session.cancelImport} />
        : auto?.status === 'running' ? <Work label="Auto" done={auto.done} total={auto.total} onCancel={session.cancelAuto} />
          : job ? <Work label="Exporting" done={job.done} total={job.total} onCancel={() => session.cancelExport(job.id)} />
            : finished ? <Bar.Item live><Check className="size-icon-sm text-success" />{autoWords(finished.job)}{finished.step ? <Button size="sm" onClick={() => void session.travel('undo', finished.step ?? undefined)}>Undo</Button> : null}</Bar.Item>
              : null}
    </Bar.Start>
    <Bar.End><Bar.Item onClick={() => store.set({ dialog: 'assistant' })}><Sparkle className="size-button-glyph" />Assistant</Bar.Item></Bar.End>
  </Bar>;
}

function Position() {
  const photos = useFlux(shownPhotos), active = useFlux((state) => state.active), selected = useFlux((state) => state.selected.length), numbers = useFlux(counts);
  if (!numbers.all) return null;
  return <>
    <Bar.Item className="tabular-nums">{numbers.picks.toLocaleString()} of {numbers.all.toLocaleString()} picked</Bar.Item>
    {photos.length ? <><Bar.Divider /><Bar.Item className="tabular-nums">{selected > 1 ? `${selected.toLocaleString()} selected` : `Photo ${photos.findIndex(({ id }) => id === active) + 1} of ${photos.length.toLocaleString()}`}</Bar.Item></> : null}
  </>;
}

function Work({ label, done, total, onCancel }: { label: string; done: number; total: number; onCancel: () => void }) {
  return <>
    <Bar.Item className="tabular-nums">{label}{total ? ` ${Math.min(done, total)} of ${total}` : '…'}</Bar.Item>
    <Progress size="sm" label={label} className="w-32" value={total ? done : null} max={total || 1} />
    <Button size="sm" onClick={onCancel}>Cancel</Button>
  </>;
}

function autoWords({ picked, rejected, edited, skipped, failed, status }: AutoJob): string {
  const parts = [edited && `${plural(edited)} edited`, picked && plural(picked, 'pick'), rejected && plural(rejected, 'reject'), skipped && `${skipped} not cropped`, failed && `${failed} failed`].filter(Boolean);
  return `Auto ${status === 'cancelled' ? 'stopped' : 'done'}: ${parts.join(', ') || 'nothing to change'}`;
}

/** The result of a run seen in this window, until the next change in the library. */
function useFinished(auto: AutoJob | null): { job: AutoJob; step: string | null } | null {
  const step = useFlux((state) => state.history.step);
  const running = useRef<string | null>(null);
  const [shown, setShown] = useState<{ job: AutoJob; step: string | null } | null>(null);
  useEffect(() => {
    if (auto?.status === 'running') { running.current = auto.id; setShown(null); }
    else if (auto && running.current === auto.id) { running.current = null; setShown({ job: auto, step }); }
  }, [auto, step]);
  return shown?.step === step ? shown : null;
}
