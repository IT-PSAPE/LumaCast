import { useEffect, useLayoutEffect, useRef, useState, type FocusEvent, type KeyboardEvent, type MouseEvent } from 'react';
import { PaperPlaneRight } from '@phosphor-icons/react';
import { formatTimerSeconds, type SlideElement, type Stage } from '@lumacast/composition';
import { STAGE_MESSAGE_MAX_LENGTH } from '@lumacast/protocol';
import { Button, cn, Label, SegmentedControl, StatusDot, Textarea, X } from '@lumacast/ui';
import { useStageEditor } from '../../contexts/asset-editor/asset-editor-context';
import { useStagePlayback } from '../../contexts/playback/playback-context';
import { notifySession, settleLive, useSessionLock } from '../../contexts/session/session-store';
import { useProjectContent } from '../../contexts/use-project-content';
import { useWorkbench } from '../../contexts/workbench-context';

const DURATIONS = [
  { value: '', label: 'Until cleared' }, { value: '10', label: '10 s' }, { value: '30', label: '30 s' },
  { value: '60', label: '1 min' }, { value: '300', label: '5 min' },
];
const DURATION_KEY = 'lumacast.stage-message.duration';
const OPEN_WIDTH = 440;
const WINDOW_MARGIN = 8;

const linksMessage = (elements: readonly SlideElement[]): boolean => elements.some(({ payload }) => (
  payload.visible !== false
  && (('binding' in payload && payload.binding?.kind === 'stage-message') || ('children' in payload && linksMessage(payload.children ?? [])))
));

/** Why a message would not be seen right now, or null when it would. */
function unseenReason(stage: Stage | null): string | null {
  if (!stage) return 'No stage is showing.';
  return linksMessage(stage.elements) ? null : `“${stage.name}” has no text linked to Stage message.`;
}

/** Writes to the people on stage. It opens over the app, so typing a long message never moves anything. */
export function StageMessageBar() {
  const { message, sendMessage, clearMessage, currentStageId } = useStagePlayback();
  const { stagesById } = useProjectContent();
  const { setCurrentStageId: editStage } = useStageEditor();
  const { actions: { setWorkbenchMode } } = useWorkbench();
  const lock = useSessionLock('show');
  const [draft, setDraft] = useState('');
  const [open, setOpen] = useState(false);
  const [duration, setDuration] = useState(() => localStorage.getItem(DURATION_KEY) ?? '');
  const island = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);

  const stage = currentStageId ? stagesById.get(currentStageId) ?? null : null;
  const unseen = unseenReason(stage);
  const text = draft.trim();
  const showsMessage = !open && !draft && message !== null;

  function close() {
    const focused = document.activeElement;
    if (focused instanceof HTMLElement && island.current?.contains(focused)) focused.blur();
    setOpen(false);
  }

  async function send() {
    if (!text || lock) return;
    const seconds = Number(duration) || null;
    setDraft('');
    close();
    try {
      await settleLive(() => sendMessage(text, seconds));
    } catch (error) {
      notifySession(error instanceof Error ? error.message : 'The message was not sent');
      setDraft((current) => current || text);
    }
  }

  function chooseDuration(value: string) {
    setDuration(value);
    localStorage.setItem(DURATION_KEY, value);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Escape') {
      event.stopPropagation();
      close();
    }
  }

  function handleInputKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    void send();
  }

  function handleBlur(event: FocusEvent<HTMLDivElement>) {
    if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
  }

  /** The space between controls belongs to the message, so pressing it keeps the bar open. */
  function handleMouseDown(event: MouseEvent<HTMLDivElement>) {
    if ((event.target as Element).closest('textarea, button')) return;
    event.preventDefault();
    input.current?.focus();
  }

  function handleClear() {
    clearMessage();
    if (open) input.current?.focus();
  }

  const { slot, content, frame } = useIslandFrame(open);

  return (
    <div ref={slot} className="relative z-10 h-control-md min-w-0 max-w-md flex-1 max-[899px]:max-w-8">
      {/* eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- The bar owns Escape and focus for the controls inside it. */}
      <div
        ref={island}
        role="group"
        aria-label="Stage message"
        data-open={open || undefined}
        title={lock ?? undefined}
        onBlur={handleBlur}
        onKeyDown={handleKeyDown}
        onMouseDown={handleMouseDown}
        style={frame}
        className={cn(
          'absolute top-0 cursor-text overflow-hidden rounded-control bg-tertiary transition-[left,width,height,background-color,box-shadow] duration-300 ease-(--motion-ease-standard) [-webkit-app-region:no-drag] motion-reduce:transition-none',
          open ? 'bg-secondary shadow-popover ring-1 ring-inset ring-focus-ring' : 'hover:bg-brand-subtle',
        )}
      >
        <div ref={content} className="@container/message" style={{ width: frame.width }}>
          <div className={cn('relative flex min-h-control-md items-start gap-2 px-2.5', !open && '@max-[120px]/message:justify-center @max-[120px]/message:px-0')}>
            <PaperPlaneRight aria-hidden="true" className={cn('mt-1.5 size-icon-md shrink-0 text-tertiary', showsMessage && 'invisible')} />
            <Textarea
              ref={input}
              value={draft}
              onValueChange={setDraft}
              onFocus={() => setOpen(true)}
              onKeyDown={handleInputKeyDown}
              rows={1}
              maxLength={STAGE_MESSAGE_MAX_LENGTH}
              disabled={lock !== null}
              aria-label="Message to the stage"
              placeholder="Message the stage"
              className={cn(
                'field-sizing-content resize-none rounded-none bg-transparent px-0 py-1.5 hover:bg-transparent focus:ring-0',
                open ? 'max-h-40 overflow-y-auto' : 'h-6 overflow-hidden pb-0 @max-[120px]/message:absolute @max-[120px]/message:inset-0 @max-[120px]/message:opacity-0',
                showsMessage && 'opacity-0',
              )}
            />
            {showsMessage && (
              <div className="pointer-events-none absolute inset-0 flex items-center gap-2 pl-2.5 pr-1 @max-[120px]/message:justify-center @max-[120px]/message:px-0">
                <StatusDot tone={unseen ? 'warning' : 'success'} size="md" />
                <Label.sm tone="primary" className="min-w-0 flex-1 truncate @max-[120px]/message:hidden">{message.text}</Label.sm>
                {message.clearAtMs !== null && <Countdown until={message.clearAtMs} className="@max-[120px]/message:hidden" />}
                <ClearButton disabled={lock !== null} onClear={handleClear} className="pointer-events-auto @max-[120px]/message:hidden" />
              </div>
            )}
          </div>

          {open && (
            <div className="flex flex-col gap-2 px-2.5 pb-2.5 pt-1">
              {message && (
                <div className="flex items-center gap-2 rounded-control bg-tertiary py-1 pl-2 pr-1">
                  <StatusDot tone={unseen ? 'warning' : 'success'} size="md" />
                  <Label.sm tone="primary" className="min-w-0 flex-1 truncate">{message.text}</Label.sm>
                  {message.clearAtMs === null
                    ? <Label.sm tone="muted" className="shrink-0">Sent {new Date(message.sentAtMs).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</Label.sm>
                    : <Countdown until={message.clearAtMs} />}
                  <ClearButton disabled={lock !== null} onClear={handleClear} />
                </div>
              )}
              {unseen && (
                <div className="flex items-center gap-2">
                  <Label.sm className="min-w-0 flex-1 text-warning">{unseen}</Label.sm>
                  {stage && <Button size="sm" onClick={() => { editStage(stage.id); setWorkbenchMode('stage-editor'); close(); }}>Edit stage</Button>}
                </div>
              )}
              <div className="flex flex-wrap items-center gap-2">
                <SegmentedControl label="How long it stays" value={duration || 'keep'} onValueChange={(value) => chooseDuration(value === 'keep' ? '' : value)}>
                  {DURATIONS.map(({ value, label }) => <SegmentedControl.Label key={label} value={value || 'keep'} className="px-2">{label}</SegmentedControl.Label>)}
                </SegmentedControl>
                <Button variant="primary" className="ml-auto" disabled={!text} onClick={() => { void send(); }}>Send</Button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function ClearButton({ onClear, className, disabled }: { onClear: () => void; className?: string; disabled: boolean }) {
  return <Button.Icon size="sm" variant="ghost" label="Clear stage message" title="Clear" disabled={disabled} onClick={onClear} className={className}><X /></Button.Icon>;
}

function Countdown({ until, className }: { until: number; className?: string }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(timer);
  }, []);
  return <Label.sm tone="muted" className={cn('shrink-0 tabular-nums', className)}>{formatTimerSeconds(Math.max(0, Math.ceil((until - now) / 1000)), 'mm:ss')}</Label.sm>;
}

/** Fills its slot in the toolbar while closed. Open, it is as wide as writing needs and as tall as its content. */
function useIslandFrame(open: boolean) {
  const slot = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const [frame, setFrame] = useState({ left: 0, width: 0, height: 0 });

  useLayoutEffect(() => {
    const box = slot.current;
    const inner = content.current;
    if (!box || !inner) return undefined;
    function measure() {
      const rect = box!.getBoundingClientRect();
      const width = open ? Math.min(Math.max(rect.width, OPEN_WIDTH), window.innerWidth - WINDOW_MARGIN * 2) : rect.width;
      const left = Math.min(Math.max(rect.left + (rect.width - width) / 2, WINDOW_MARGIN), window.innerWidth - WINDOW_MARGIN - width) - rect.left;
      const next = { left: open ? left : 0, width, height: open ? inner!.offsetHeight : rect.height };
      setFrame((current) => (current.left === next.left && current.width === next.width && current.height === next.height ? current : next));
    }
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    observer.observe(inner);
    window.addEventListener('resize', measure);
    return () => { observer.disconnect(); window.removeEventListener('resize', measure); };
  }, [open]);

  return { slot, content, frame };
}
