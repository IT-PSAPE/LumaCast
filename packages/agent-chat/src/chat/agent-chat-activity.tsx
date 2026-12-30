// What the assistant did for one reply. While it works, a live line says what
// is happening now, with the only spinner, and the current step lies open under
// it. Once the reply has settled, all of it folds into one line.
import {
  Broadcast, Clock, Eye, FileText, MagnifyingGlass, PencilSimple, Trash, Warning,
} from '@phosphor-icons/react';
import { useState, type ReactNode } from 'react';
import type { AgentChangeRow } from '@lumacast/agent-model';
import { Button, cn, CaretDown, CaretRight, Check, Minus, Plus, Spinner, TextT } from '@lumacast/ui';
import { useAgentApp, type Glyph } from '../app';
import type { AgentPermissionPrompt } from '../permission-queue';
import { ApprovalRequest } from './agent-chat-approval';
import { useOpenAssistantSettings } from './agent-chat-context';
import { formatCount, formatDuration } from './agent-chat-format';
import { ChatPicture } from './agent-chat-picture';
import { isToolCallSettled, sentenceText, type NamedObject, type Sentence, type StepIcon, type ToolCallPart } from './sentence';

const STEP_ICONS: Record<StepIcon, Glyph> = {
  search: MagnifyingGlass, look: Eye, text: TextT, add: Plus, delete: Trash, live: Broadcast, file: FileText, edit: PencilSimple,
};

const SHIMMER = 'animate-chat-shimmer bg-size-[200%_100%] bg-clip-text text-transparent bg-[linear-gradient(90deg,var(--text-color-tertiary),var(--text-color-primary),var(--text-color-tertiary))] motion-reduce:animate-none motion-reduce:bg-none motion-reduce:text-secondary';

// ─── Shared parts ────────────────────────────────────────────

function Caret({ open }: { open: boolean }) {
  const Icon = open ? CaretDown : CaretRight;
  return <Icon aria-hidden="true" className="size-icon-sm shrink-0 text-tertiary" />;
}

const LINE = 'flex max-w-full items-center gap-1.5 rounded-control py-1 text-left outline-none focus-visible:ring-2 focus-visible:ring-focus-ring';

/** The line at the top of a reply's activity: a button when there is something under it. */
function Line({ open, onToggle, children }: { open: boolean; onToggle: (() => void) | null; children: ReactNode }) {
  if (!onToggle) return <div className={LINE}>{children}</div>;
  return (
    <button type="button" aria-expanded={open} onClick={onToggle} className={cn(LINE, 'cursor-pointer')}>
      {children}
      <Caret open={open} />
    </button>
  );
}

function Steps({ children }: { children: ReactNode }) {
  return <div className="ml-1.5 flex flex-col border-l border-secondary pl-3">{children}</div>;
}

function ObjectChip({ object }: { object: NamedObject }) {
  const Icon = useAgentApp().objectIcons[object.kind];
  return (
    <span className="inline-flex max-w-full min-w-0 items-center gap-1 rounded-control border border-secondary bg-surface-raised px-1.5 py-0.5 text-label-sm text-primary">
      {Icon ? <Icon aria-hidden="true" className="size-icon-sm shrink-0" /> : null}
      <span title={object.name} className="min-w-0 truncate">{object.name}</span>
    </span>
  );
}

function SentenceLine({ sentence }: { sentence: Sentence }) {
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-x-1 gap-y-0.5">
      {sentence.map((part, index) => typeof part === 'string'
        ? <span key={index} className="wrap-anywhere">{part}</span>
        : <ObjectChip key={index} object={part} />)}
    </span>
  );
}

function ResultRow({ row }: { row: AgentChangeRow }) {
  const detail = row.before === undefined ? row.after : `${row.before} → ${row.after || 'nothing'}`;
  return (
    <div className="flex min-w-0 gap-2 py-0.5 text-body-sm">
      <span className="max-w-1/2 shrink-0 truncate text-tertiary">{row.label}</span>
      {detail ? <span title={detail} className="min-w-0 truncate text-secondary">{detail}</span> : null}
    </div>
  );
}

function AllowInSettings() {
  return <Button size="sm" className="my-1" onClick={useOpenAssistantSettings('folders')}>Allow in Settings</Button>;
}

// ─── Step ────────────────────────────────────────────────────

function Step({ part, openByDefault = false }: { part: ToolCallPart; openByDefault?: boolean }) {
  const words = useAgentApp().useWords();
  // Null until clicked, so the running step can open and close by itself.
  const [chosen, setChosen] = useState<boolean | null>(null);
  const summary = words.summarize(part);
  const sentence = sentenceText(summary.sentence);
  const failed = part.status === 'failed';
  const pictures = part.pictures ?? [];
  const hasDetail = summary.rows.length > 0 || summary.error !== null || pictures.length > 0;
  // A picture is what the step was for, so it is not folded away.
  const open = hasDetail && (chosen ?? (openByDefault || pictures.length > 0 || summary.needsSettings === true));
  const Icon = failed ? Warning : STEP_ICONS[summary.icon];
  const tone = failed ? 'text-error' : open || !isToolCallSettled(part.status) ? 'text-primary' : 'text-secondary';
  const content = (
    <>
      <Icon aria-hidden="true" className={cn('size-3.5 shrink-0', !failed && 'text-secondary')} />
      <SentenceLine sentence={summary.sentence} />
    </>
  );
  const line = cn(LINE, 'gap-2 text-body-md', tone);

  return (
    <div className="animate-chat-enter motion-reduce:animate-none">
      {hasDetail ? (
        <button type="button" aria-expanded={open} onClick={() => setChosen(!open)} className={cn(line, 'cursor-pointer')}>
          {content}
          <Caret open={open} />
        </button>
      ) : <div className={line}>{content}</div>}
      {open ? (
        <div className="pb-1">
          {pictures.map((picture) => (
            <div key={picture.id} className="flex py-1">
              <ChatPicture picture={picture} name={sentence} size="h-40 w-full" className="max-h-50 max-w-full" />
            </div>
          ))}
          {summary.rows.map((row, index) => <ResultRow key={index} row={row} />)}
          {summary.hiddenRows > 0 ? <div className="py-0.5 text-body-sm text-tertiary">and {summary.hiddenRows} more</div> : null}
          {summary.error ? <div className="select-text py-0.5 text-body-sm text-secondary wrap-anywhere">{summary.error}</div> : null}
          {summary.needsSettings ? <AllowInSettings /> : null}
        </div>
      ) : null}
    </div>
  );
}

// ─── While the reply runs ────────────────────────────────────

export function LiveActivity({ steps, prompt, writing }: { steps: ToolCallPart[]; prompt: AgentPermissionPrompt | null; writing: boolean }) {
  const words = useAgentApp().useWords();
  const [open, setOpen] = useState(true);
  const current = steps.find((part) => !isToolCallSettled(part.status)) ?? null;
  const now = current ? `${sentenceText(words.summarize(current).sentence)}…` : writing ? 'Writing…' : 'Thinking…';
  // The step that is running lies open; between steps, the last one stays so.
  const openStep = current ?? steps.at(-1);
  // A request and its step arrive separately, and share no id.
  const asking = prompt ? steps.find((part) => part.status === 'awaiting_permission' && part.actionId === prompt.actionId) : undefined;

  return (
    <div className="w-full">
      <Line open={open || prompt !== null} onToggle={steps.length > 0 && !prompt ? () => setOpen(!open) : null}>
        {prompt ? (
          <>
            <Clock aria-hidden="true" className="size-icon-md shrink-0 text-warning" />
            <span className="text-label-sm text-primary">Waiting for you</span>
          </>
        ) : (
          <>
            <Spinner tone="brand" size="md" className="size-3.5" />
            <span className={cn('min-w-0 truncate text-body-md', SHIMMER)}>{now}</span>
          </>
        )}
      </Line>
      {/* A question is never hidden behind a closed list. */}
      {(open && steps.length > 0) || prompt ? (
        <Steps>
          {steps.map((part) => (
            <div key={part.callId}>
              <Step part={part} openByDefault={part === openStep && part !== asking} />
              {prompt && part === asking ? <ApprovalRequest key={prompt.requestId} prompt={prompt} /> : null}
            </div>
          ))}
          {prompt && !asking ? <ApprovalRequest key={prompt.requestId} prompt={prompt} /> : null}
        </Steps>
      ) : null}
    </div>
  );
}

// ─── Once it has settled ─────────────────────────────────────

function timeWorked(steps: ToolCallPart[]): string | null {
  const times = (values: (string | null)[]) => values.filter((value): value is string => value !== null).map((value) => new Date(value).getTime());
  const started = times(steps.map((part) => part.startedAt));
  const finished = times(steps.map((part) => part.finishedAt));
  if (started.length === 0 || finished.length === 0) return null;
  return formatDuration(Math.max(...finished) - Math.min(...started));
}

export function SettledActivity({ steps, stopped }: { steps: ToolCallPart[]; stopped: boolean }) {
  const words = useAgentApp().useWords();
  const [chosen, setOpen] = useState<boolean | null>(null);
  const failed = steps.filter((part) => part.status === 'failed'), failures = failed.length;
  const open = chosen ?? failed.some((part) => words.summarize(part).needsSettings);
  const taken = steps.filter((part) => part.status !== 'cancelled').length;
  const worked = timeWorked(steps);
  const outcome = failures > 0 ? `${formatCount(failures, 'step')} failed` : formatCount(steps.length, 'step');
  const label = stopped ? (taken > 0 ? `Stopped after ${formatCount(taken, 'step')}` : 'Stopped')
    : worked ? `Worked for ${worked} · ${outcome}` : outcome;

  return (
    <div className="w-full">
      <Line open={open} onToggle={steps.length > 0 ? () => setOpen(!open) : null}>
        {stopped ? <Minus aria-hidden="true" className="size-icon-md shrink-0 text-tertiary" />
          : failures > 0 ? <Warning aria-hidden="true" className="size-icon-md shrink-0 text-warning" />
          : <Check aria-hidden="true" className="size-icon-md shrink-0 text-success" />}
        <span className="text-label-sm text-primary">{label}</span>
      </Line>
      {/* Whoever opens a failed reply wants to know why, without a second click. */}
      {open ? <Steps>{steps.map((part) => <Step key={part.callId} part={part} openByDefault={part.status === 'failed'} />)}</Steps> : null}
    </div>
  );
}
