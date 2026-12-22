import { Copy, Pause, Play, Trash } from '@phosphor-icons/react';
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { createId, type Id } from '@lumacast/kernel';
import type { Timer, TimerFormat, TimerKind, TimerReading, TimerRunState, TimerThreshold } from '@lumacast/composition';
import { Accordion, ColorField, EmptyState, Button, cn, ContextMenu, DropdownMenu, useContextMenuTrigger, Select, Checkbox, Input, useConfirm, Field, Panel, ArrowCounterClockwise, DotsThree, Plus } from '@lumacast/ui';
import { BinControlsSearchField, useBinControls } from '@renderer/components/controls/bin-controls';
import { BinShell } from '@renderer/components/layout/bin-shell';
import { FieldInput } from '@renderer/components/form/field';
import { RenameField, type RenameFieldHandle } from '@renderer/components/form/rename-field';
import { useTimers } from '@renderer/contexts/timers/timers-context';
import { useSessionLock } from '@renderer/contexts/session/session-store';
import { filterByText } from '../../utils/filter-by-text';
import { formatDurationInput, parseDurationSeconds } from './timer-duration-input';

type TimerPatch = Partial<Omit<Timer, 'id' | 'createdAt' | 'updatedAt'>>;

export function TimersPanel() {
  const { timers, runStates, readings, createTimer, updateTimer, deleteTimer, duplicateTimer, toggle, reset, pauseAll, resetAll } = useTimers();
  const { state: { searchValue } } = useBinControls();
  const [openIds, setOpenIds] = useState<string[]>([]);
  const [editTarget, setEditTarget] = useState<{ id: Id } | null>(null);
  const rowIdPrefix = useId();
  const showLocked = useSessionLock('show') !== null;
  const confirm = useConfirm();

  const filtered = useMemo(
    () => filterByText(timers, searchValue, (timer: Timer) => [timer.name]),
    [timers, searchValue],
  );
  const timerNameCounts = new Map<string, number>();
  for (const { name } of filtered) {
    timerNameCounts.set(name, (timerNameCounts.get(name) ?? 0) + 1);
  }

  useEffect(() => {
    if (!editTarget) return;
    let cancelled = false;
    let frame = requestAnimationFrame(() => {
      const row = document.getElementById(`${rowIdPrefix}-${editTarget.id}`);
      const trigger = row?.querySelector<HTMLButtonElement>('button[aria-expanded="true"]');
      if (!row || !trigger) return;
      const reveal = () => row.scrollIntoView?.({ block: 'start' });
      trigger.focus({ preventScroll: true });
      reveal();

      // A row at the bottom can move farther up once its settings finish expanding.
      const panelId = trigger.getAttribute('aria-controls');
      const panel = panelId ? document.getElementById(panelId) : null;
      frame = requestAnimationFrame(() => {
        const animations = panel?.getAnimations?.() ?? [];
        void Promise.allSettled(animations.map((animation) => animation.finished)).then(() => {
          if (!cancelled && document.activeElement === trigger && trigger.getAttribute('aria-expanded') === 'true') {
            reveal();
          }
        });
      });
    });
    return () => {
      cancelled = true;
      cancelAnimationFrame(frame);
    };
  }, [editTarget, rowIdPrefix]);

  async function handleDelete(timer: Timer) {
    const ok = await confirm({
      title: `Delete "${timer.name}"?`,
      description: 'This action cannot be undone.',
      confirmLabel: 'Delete',
      tone: 'danger',
    });
    // deleteTimer may race a concurrent delete of the same row; the store
    // layer has already surfaced the failure, so absorb the rethrow here.
    if (ok) await deleteTimer(timer.id).catch(() => undefined);
  }

  function handleEditTimer(timerId: Id) {
    setOpenIds((ids) => ids.includes(timerId) ? ids : [...ids, timerId]);
    setEditTarget({ id: timerId });
  }

  return (
    <BinShell>
      <Panel.Subheader>
        <div className="ml-auto w-full min-w-0 max-w-width-md">
          <BinControlsSearchField placeholder="Search timers…" />
        </div>
        <div className="flex shrink-0 items-center gap-1" data-shortcuts-scope="ignore">
          <Button.Icon label="Add timer" onClick={() => { void createTimer(); }}>
            <Plus />
          </Button.Icon>
          <DropdownMenu
            align="end"
            trigger={<Button.Icon label="More timer actions" variant="ghost" size="md"><DotsThree /></Button.Icon>}
          >
            <DropdownMenu.Submenu label="Edit timer" disabled={filtered.length === 0}>
              {filtered.map((timer, index) => (
                <DropdownMenu.Item
                  key={timer.id}
                  id={timer.id}
                  label={(timerNameCounts.get(timer.name) ?? 0) > 1 ? `Row ${index + 1} · ${timer.name}` : timer.name}
                  onSelect={() => handleEditTimer(timer.id)}
                />
              ))}
            </DropdownMenu.Submenu>
            <DropdownMenu.Separator />
            <DropdownMenu.Item label="Reset all" icon={<ArrowCounterClockwise />} disabled={showLocked} onSelect={resetAll} />
            <DropdownMenu.Item label="Pause all" icon={<Pause />} disabled={showLocked} onSelect={pauseAll} />
          </DropdownMenu>
        </div>
      </Panel.Subheader>
      <BinShell.Content data-shortcuts-scope="ignore">
        {timers.length === 0 ? (
          <EmptyState.Root fill>
            <EmptyState.Title>No timers yet.</EmptyState.Title>
          </EmptyState.Root>
        ) : (
          <Accordion multiple value={openIds} onValueChange={setOpenIds}>
            {filtered.map((timer) => (
              <ContextMenu.Root key={timer.id}>
                <TimerRow
                  rowId={`${rowIdPrefix}-${timer.id}`}
                  timer={timer}
                  locked={showLocked}
                  runStatus={runStates[timer.id]?.status ?? 'idle'}
                  reading={readings[timer.id] ?? null}
                  onToggle={() => toggle(timer.id)}
                  onReset={() => reset(timer.id)}
                  onRename={(name) => { void updateTimer(timer.id, { name }); }}
                  onUpdate={(patch) => { void updateTimer(timer.id, patch); }}
                  onDuplicate={() => { void duplicateTimer(timer.id); }}
                  onDelete={() => { void handleDelete(timer); }}
                />
              </ContextMenu.Root>
            ))}
          </Accordion>
        )}
      </BinShell.Content>
    </BinShell>
  );
}

// ─── Row ─────────────────────────────────────────────────

interface TimerRowProps {
  rowId: string;
  timer: Timer;
  /** Another operator runs the timers. Their settings stay editable. */
  locked: boolean;
  runStatus: TimerRunState['status'];
  reading: TimerReading | null;
  onToggle: () => void;
  onReset: () => void;
  onRename: (name: string) => void;
  onUpdate: (patch: TimerPatch) => void;
  onDuplicate: () => void;
  onDelete: () => void;
}

function TimerRow({ rowId, timer, locked, runStatus, reading, onToggle, onReset, onRename, onUpdate, onDuplicate, onDelete }: TimerRowProps) {
  const renameRef = useRef<RenameFieldHandle>(null);
  const { ref: triggerRef, ...triggerHandlers } = useContextMenuTrigger({ onDelete });
  const isCountdownToTime = timer.kind === 'countdown-to-time';
  const phase = reading?.phase ?? 'idle';
  const readoutColor = reading?.color ?? null;

  return (
    <>
      <Accordion.Item value={timer.id} className="border-b border-secondary last:border-b-0">
        {/* eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- The focusable timer row owns its shortcuts. */}
        <div
          {...triggerHandlers}
          id={rowId}
          ref={triggerRef}
          role="group"
          aria-label={timer.name}
          data-shortcut-id={timer.id}
          onKeyDown={(event) => {
            if (event.target !== event.currentTarget) return;
            triggerHandlers.onKeyDown(event);
            if (event.defaultPrevented || event.nativeEvent.isComposing
              || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
            if (event.key === 'F2' || event.key === ' ') {
              event.preventDefault();
              event.stopPropagation();
              if (event.repeat) return;
              if (event.key === 'F2') renameRef.current?.startEditing();
              else if (!locked && !isCountdownToTime) onToggle();
            }
          }}
          className="flex items-center gap-1.5 px-1.5 py-1.5 outline-none focus-visible:ring-2 focus-visible:ring-brand"
        >
          <Accordion.Trigger
            aria-label="Toggle timer settings"
            headerClassName="flex-none"
            className="flex-none rounded-control p-1 text-tertiary transition-colors hover:bg-tertiary hover:text-primary"
          />
          <div className="min-w-0 flex-1">
            <RenameField ref={renameRef} value={timer.name} onValueChange={onRename} label="Timer name" className="text-label-sm" />
          </div>
          <span
            className={cn(
              'shrink-0 font-mono text-body-sm tabular-nums',
              !readoutColor && phase === 'idle' && 'text-tertiary',
              !readoutColor && (phase === 'overrun' || phase === 'finished') && 'text-error',
              !readoutColor && (phase === 'running' || phase === 'paused') && 'text-primary',
            )}
            style={readoutColor ? { color: readoutColor } : undefined}
          >
            {reading?.text ?? '--:--'}
          </span>
          <Button.Icon
            label={runStatus === 'running' ? 'Pause' : 'Start'}
            disabled={locked || isCountdownToTime}
            onClick={onToggle}
          >
            {runStatus === 'running' ? <Pause /> : <Play />}
          </Button.Icon>
          <Button.Icon label="Reset" variant="ghost" disabled={locked} onClick={onReset}>
            <ArrowCounterClockwise />
          </Button.Icon>
        </div>
        <Accordion.Content keepMounted className="p-0">
          <TimerConfig timer={timer} onUpdate={onUpdate} />
        </Accordion.Content>
      </Accordion.Item>
      <ContextMenu.Portal>
        <ContextMenu.Menu>
          <ContextMenu.Item onSelect={() => { renameRef.current?.startEditing(); }}>Rename</ContextMenu.Item>
          <ContextMenu.Item onSelect={onDuplicate}>
            <span className="inline-flex items-center gap-1.5"><Copy className="size-icon-md" />Duplicate</span>
          </ContextMenu.Item>
          <ContextMenu.Separator />
          <ContextMenu.Item variant="destructive" onSelect={onDelete}>
            <span className="inline-flex items-center gap-1.5"><Trash className="size-icon-md" />Delete</span>
          </ContextMenu.Item>
        </ContextMenu.Menu>
      </ContextMenu.Portal>
    </>
  );
}

// Persisted data, not chrome: a new threshold is stored with this explicit hex
// (a CSS variable cannot be saved into a project), chosen to read as "warning".
const DEFAULT_THRESHOLD_COLOR = '#facc15';

// ─── Expanded config ─────────────────────────────────────

function TimerConfig({ timer, onUpdate }: { timer: Timer; onUpdate: (patch: TimerPatch) => void }) {
  const targetTimeId = useId();
  const durationDraft = useDurationDraft(timer.durationSeconds, (next) => onUpdate({ durationSeconds: next }));
  const elapsedStartDraft = useDurationDraft(timer.elapsedStartSeconds, (next) => onUpdate({ elapsedStartSeconds: next }));
  const elapsedEndDraft = useOptionalDurationDraft(timer.elapsedEndSeconds, (next) => onUpdate({ elapsedEndSeconds: next }));

  function handleAddThreshold() {
    const next: TimerThreshold = { id: createId(), atSeconds: 30, color: DEFAULT_THRESHOLD_COLOR };
    onUpdate({ thresholds: sortThresholds([...timer.thresholds, next]) });
  }

  function handleRemoveThreshold(id: Id) {
    onUpdate({ thresholds: timer.thresholds.filter((threshold) => threshold.id !== id) });
  }

  function handleThresholdSecondsCommit(id: Id, seconds: number) {
    onUpdate({ thresholds: sortThresholds(timer.thresholds.map((threshold) => (threshold.id === id ? { ...threshold, atSeconds: seconds } : threshold))) });
  }

  function handleThresholdColorChange(id: Id, color: string) {
    onUpdate({ thresholds: timer.thresholds.map((threshold) => (threshold.id === id ? { ...threshold, color } : threshold)) });
  }

  return (
    <div className="flex flex-col gap-2 px-1.5 pb-2 pt-1">
      <Field>
        <Field.Label>Kind</Field.Label>
        <Select
          value={timer.kind}
          onValueChange={(value) => onUpdate({ kind: value as TimerKind })}
        >
          <Select.Option value="countdown">Countdown</Select.Option>
          <Select.Option value="countdown-to-time">Countdown to time</Select.Option>
          <Select.Option value="elapsed">Elapsed</Select.Option>
        </Select>
      </Field>

      {timer.kind === 'countdown' && (
        <FieldInput
          label="Duration"
          value={durationDraft.draft}
          onChange={durationDraft.setDraft}
          onBlur={durationDraft.commit}
          onKeyDown={durationDraft.handleKeyDown}
        />
      )}

      {timer.kind === 'countdown-to-time' && (
        <label htmlFor={targetTimeId} className="flex min-w-0 flex-col gap-0.5 text-body-sm text-secondary">
          <span className="truncate">Target time</span>
          <Input
            id={targetTimeId}
            type="time"
            step={1}
            value={timer.targetTime ?? ''}
            onChange={(event) => onUpdate({ targetTime: event.target.value === '' ? null : event.target.value })}
            className="w-full"
          />
        </label>
      )}

      {timer.kind === 'elapsed' && (
        <div className="flex gap-1.5">
          <FieldInput
            label="Start"
            value={elapsedStartDraft.draft}
            onChange={elapsedStartDraft.setDraft}
            onBlur={elapsedStartDraft.commit}
            onKeyDown={elapsedStartDraft.handleKeyDown}
          />
          <FieldInput
            label="End"
            placeholder="No end"
            value={elapsedEndDraft.draft}
            onChange={elapsedEndDraft.setDraft}
            onBlur={elapsedEndDraft.commit}
            onKeyDown={elapsedEndDraft.handleKeyDown}
          />
        </div>
      )}

      <Field>
        <Field.Label>Format</Field.Label>
        <Select
          value={timer.format}
          onValueChange={(value) => onUpdate({ format: value as TimerFormat })}
        >
          <Select.Option value="mm:ss">MM:SS</Select.Option>
          <Select.Option value="hh:mm:ss">HH:MM:SS</Select.Option>
        </Select>
      </Field>

      <Checkbox checked={timer.allowOverrun} label="Allow overrun" onCheckedChange={(checked) => onUpdate({ allowOverrun: checked })} />

      <div className="flex flex-col gap-1.5 border-t border-secondary pt-2">
        {timer.thresholds.map((threshold) => (
          <ThresholdRow
            key={threshold.id}
            threshold={threshold}
            onCommitSeconds={(seconds) => handleThresholdSecondsCommit(threshold.id, seconds)}
            onColorChange={(color) => handleThresholdColorChange(threshold.id, color)}
            onRemove={() => handleRemoveThreshold(threshold.id)}
          />
        ))}
        <Button variant="ghost" className="self-start" onClick={handleAddThreshold}>
          <span className="inline-flex items-center gap-1.5"><Plus className="size-icon-md" />Add threshold</span>
        </Button>
      </div>
    </div>
  );
}

function ThresholdRow({ threshold, onCommitSeconds, onColorChange, onRemove }: {
  threshold: TimerThreshold;
  onCommitSeconds: (seconds: number) => void;
  onColorChange: (color: string) => void;
  onRemove: () => void;
}) {
  const draft = useDurationDraft(threshold.atSeconds, onCommitSeconds);

  return (
    <div className="flex items-center gap-1.5">
      <FieldInput
        ariaLabel="Threshold time"
        value={draft.draft}
        onChange={draft.setDraft}
        onBlur={draft.commit}
        onKeyDown={draft.handleKeyDown}
      />
      <Field labelPlacement="hidden">
        <Field.Label>Threshold colour</Field.Label>
        <ColorField
          value={threshold.color}
          onValueChange={onColorChange}
          allowAlpha={false}
          size="lg"
          className="w-28 shrink-0"
        />
      </Field>
      <Button.Icon label="Remove threshold" variant="ghost" onClick={onRemove}>
        <Trash />
      </Button.Icon>
    </div>
  );
}

function sortThresholds(thresholds: TimerThreshold[]): TimerThreshold[] {
  return [...thresholds].sort((a, b) => a.atSeconds - b.atSeconds);
}

// ─── Duration draft helpers ──────────────────────────────
// A local text draft that only reaches `updateTimer` on blur/Enter, per the
// app's field convention of not committing free-text inputs per keystroke.
// Shared across the timer duration, elapsed start/end, and threshold fields.

function useDurationDraft(seconds: number, onCommit: (next: number) => void) {
  const [draft, setDraft] = useState(() => formatDurationInput(seconds));

  useEffect(() => {
    setDraft(formatDurationInput(seconds));
  }, [seconds]);

  function commit() {
    const parsed = parseDurationSeconds(draft);
    if (parsed === null) {
      setDraft(formatDurationInput(seconds));
      return;
    }
    if (parsed !== seconds) onCommit(parsed);
    setDraft(formatDurationInput(parsed));
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'Enter') {
      event.preventDefault();
      commit();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      setDraft(formatDurationInput(seconds));
    }
  }

  return { draft, setDraft, commit, handleKeyDown };
}

function useOptionalDurationDraft(seconds: number | null, onCommit: (next: number | null) => void) {
  const [draft, setDraft] = useState(() => (seconds === null ? '' : formatDurationInput(seconds)));

  useEffect(() => {
    setDraft(seconds === null ? '' : formatDurationInput(seconds));
  }, [seconds]);

  function commit() {
    const trimmed = draft.trim();
    if (trimmed === '') {
      if (seconds !== null) onCommit(null);
      setDraft('');
      return;
    }
    const parsed = parseDurationSeconds(trimmed);
    if (parsed === null) {
      setDraft(seconds === null ? '' : formatDurationInput(seconds));
      return;
    }
    if (parsed !== seconds) onCommit(parsed);
    setDraft(formatDurationInput(parsed));
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'Enter') {
      event.preventDefault();
      commit();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      setDraft(seconds === null ? '' : formatDurationInput(seconds));
    }
  }

  return { draft, setDraft, commit, handleKeyDown };
}
