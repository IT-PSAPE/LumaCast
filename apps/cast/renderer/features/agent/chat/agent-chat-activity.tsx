import { CaretDown, CaretRight, Check, Circle, CircleNotch, Clock, Minus, Prohibit, Warning, X } from '@phosphor-icons/react';
import { useState } from 'react';
import type { AgentToolCallStatus } from '@lumacast/protocol';
import { cn, Label, ListRow } from '@lumacast/ui';
import { isToolCallSettled, summarizeToolCall, toolCallLabel, type ToolCallPart } from './tool-call-summary';

function formatStepDuration(milliseconds: number): string {
  const totalSeconds = Math.max(0, Math.round(milliseconds / 1000));
  if (totalSeconds < 1) return '<1s';
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}m ${seconds}s`;
}

function summarizeActivityGroup(parts: ToolCallPart[]): string {
  const stepCount = `${parts.length} step${parts.length === 1 ? '' : 's'}`;
  const startedAt = parts.map((part) => part.startedAt).filter((value): value is string => value != null);
  const finishedAt = parts.map((part) => part.finishedAt).filter((value): value is string => value != null);
  if (startedAt.length === 0 || finishedAt.length === 0) return stepCount;
  const earliestStart = Math.min(...startedAt.map((value) => new Date(value).getTime()));
  const latestFinish = Math.max(...finishedAt.map((value) => new Date(value).getTime()));
  return `Worked for ${formatStepDuration(latestFinish - earliestStart)} · ${stepCount}`;
}

// Expansion is captured once at mount and never reset on settling: a group
// still running when it mounts opens immediately and stays open once it
// settles (so the finished steps don't get yanked away mid-read); a settled
// group loaded from history mounts collapsed. Only a click changes it after that.
export function ActivityGroup({ parts }: { parts: ToolCallPart[] }) {
  const [expanded, setExpanded] = useState(() => parts.some((part) => !isToolCallSettled(part.status)));
  const allSettled = parts.every((part) => isToolCallSettled(part.status));
  const anyUnsuccessful = parts.some((part) => part.status === 'failed' || part.status === 'denied');
  const firstUnsettled = parts.find((part) => !isToolCallSettled(part.status)) ?? null;

  const glyph = !allSettled && firstUnsettled ? (
    <CircleNotch className="size-icon-sm shrink-0 animate-spin text-brand" />
  ) : anyUnsuccessful ? (
    <Warning className="size-icon-sm shrink-0 text-warning" />
  ) : (
    <Check className="size-icon-sm shrink-0 text-success" />
  );
  const label = !allSettled && firstUnsettled ? toolCallLabel(firstUnsettled) : summarizeActivityGroup(parts);

  return (
    <div className="w-full max-w-[85%] animate-chat-enter motion-reduce:animate-none">
      <ListRow
        as="button"
        density="compact"
        aria-expanded={expanded}
        onClick={() => setExpanded((value) => !value)}
        className="w-full"
      >
        <ListRow.Leading>{glyph}</ListRow.Leading>
        <ListRow.Content><Label.xs tone="primary">{label}</Label.xs></ListRow.Content>
        <ListRow.Trailing>{expanded ? <CaretDown className="size-icon-xs" /> : <CaretRight className="size-icon-xs" />}</ListRow.Trailing>
      </ListRow>
      {expanded ? (
        <div className="ml-1.5 flex flex-col gap-1 border-l border-secondary pl-3">
          {parts.map((part) => <ActivityStepRow key={part.callId} part={part} />)}
        </div>
      ) : null}
    </div>
  );
}

function ActivityStepGlyph({ status }: { status: AgentToolCallStatus }) {
  switch (status) {
    case 'running':
      return <CircleNotch className="size-icon-sm shrink-0 animate-spin text-brand" />;
    case 'awaiting_permission':
      return <Clock className="size-icon-sm shrink-0 text-warning" />;
    case 'pending':
      return <Circle className="size-icon-sm shrink-0 text-tertiary" />;
    case 'succeeded':
      return <Check className="size-icon-sm shrink-0 text-success" />;
    case 'failed':
      return <X className="size-icon-sm shrink-0 text-error" />;
    case 'denied':
      return <Prohibit className="size-icon-sm shrink-0 text-warning" />;
    case 'cancelled':
      return <Minus className="size-icon-sm shrink-0 text-tertiary" />;
    default:
      return null;
  }
}

const MAX_VISIBLE_ITEMS = 6;

function ActivityStepRow({ part }: { part: ToolCallPart }) {
  const summary = summarizeToolCall(part);
  const label = toolCallLabel(part);
  const visibleItems = summary.items.slice(0, MAX_VISIBLE_ITEMS);
  const hiddenCount = summary.items.length - visibleItems.length;

  return (
    <div className="flex items-start gap-1.5 py-0.5 text-xs leading-5 animate-chat-enter motion-reduce:animate-none">
      <ActivityStepGlyph status={part.status} />
      <div className="min-w-0 flex-1">
        <span className="text-primary">{label}</span>
        {visibleItems.length > 0 ? (
          <>
            <span className="text-primary">:</span>
            <span className="text-tertiary"> {visibleItems.join(', ')}{hiddenCount > 0 ? ` +${hiddenCount} more` : ''}</span>
          </>
        ) : null}
        {summary.detail ? (
          <div className={cn('text-xs', part.status === 'denied' ? 'text-warning' : 'text-error')}>{summary.detail}</div>
        ) : null}
      </div>
    </div>
  );
}
