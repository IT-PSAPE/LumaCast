import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import { Copy, Trash } from '@phosphor-icons/react';
import {
  describeCueLines,
  findStep,
  locateStep,
  MIN_DECISION_PATHS,
  OTHERWISE,
  ROOT_STEPS,
  type Automation,
  type StepListRef,
} from '@lumacast/automation';
import { EmptyState, Plus, PointContextMenu, Popover, ScrollArea, usePointContextMenu, type MenuEntry } from '@lumacast/ui';
import { hasPrimaryModifier, menuCommandClaimRegistry, menuCommandForEvent } from '@lumacast/commands';
import { useProjectContent } from '@renderer/contexts/use-project-content';
import { SessionLockLine } from '@renderer/features/session';
import { castApi } from '@renderer/runtime/cast-gateway';
import {
  FLOW_CARD_WIDTH,
  FLOW_LABEL_HEIGHT,
  FLOW_TRIGGER_WIDTH,
  flowMarks,
  isLineTravelled,
  layoutFlow,
  linePath,
  useAutomation,
  type FlowNode,
} from '../../features/automation';
import { AddStepMenu, addStepEntries } from './add-step-menu';
import { focusDuplicatedStep } from './automation-selection-shortcuts';
import { FlowCard } from './flow-card';
import { FlowLabel } from './flow-label';
import { clampZoom, FlowZoom } from './flow-zoom';
import { PathFields } from './path-fields';
import { RunControls } from './run-controls';
import { useAutomationEditorScreen, type FlowSelection } from './screen-context';
import { DecisionIcon, ParallelIcon, StepIcon, TriggerIcon, WaitIcon } from './step-icon';
import { describePath, formatRemaining, formatWait, STEP_WORDS, TRIGGER_WHEN } from './step-text';
import { useConfirmRemoveStep } from './use-confirm-remove-step';
import { useNow } from './use-now';
import { useTriggerSources } from './use-trigger-sources';
import { WaitFields } from './wait-fields';

/** Matches `pt-7 @max-[50rem]:pt-16` on the canvas: in a narrow one the trigger card starts below the run buttons. */
const topSpace = (canvasWidth: number) => (canvasWidth < 800 ? 64 : 28);
const SIDE = 32;
/** Keeps the last + clear of the zoom buttons. */
const BOTTOM = 72;
const DOTS = 16;

export function AutomationEditorFlowCanvas() {
  const { state: { currentAutomation } } = useAutomationEditorScreen();
  if (!currentAutomation) {
    return (
      <div data-shortcut-panel="flow" tabIndex={-1} role="group" aria-label="Automation flow" className="size-full">
        <EmptyState.Root fill>
          <EmptyState.Title>Select an automation to edit</EmptyState.Title>
          <EmptyState.Description>Pick one from the list, or add a new one with the + button.</EmptyState.Description>
        </EmptyState.Root>
      </div>
    );
  }
  return <FlowCanvas key={currentAutomation.id} automation={currentAutomation} />;
}

function selectionOf(node: FlowNode): FlowSelection {
  if (node.kind === 'trigger') return { kind: 'trigger' };
  if (node.kind === 'path') return { kind: 'path', stepId: node.stepId!, pathId: node.pathId! };
  return { kind: 'step', stepId: node.stepId! };
}

function isSelected(node: FlowNode, selection: FlowSelection | null): boolean {
  if (!selection) return false;
  const own = selectionOf(node);
  if (own.kind === 'trigger' || selection.kind === 'trigger') return own.kind === selection.kind;
  if (own.kind === 'path') return selection.kind === 'path' && selection.stepId === own.stepId && selection.pathId === own.pathId;
  return selection.kind === 'step' && selection.stepId === own.stepId;
}

function FlowCanvas({ automation }: { automation: Automation }) {
  const { state: { steps, selection, editingKey, run, isRunning }, actions } = useAutomationEditorScreen();
  const { select, editLabel, addStep, duplicateStep } = actions;
  const { state: { bindings } } = useAutomation();
  const remove = useConfirmRemoveStep();
  const menu = usePointContextMenu();
  const [menuNode, setMenuNode] = useState<FlowNode | null>(null);
  const [editedLabel, setEditedLabel] = useState<HTMLButtonElement | null>(null);
  const [openSlot, setOpenSlot] = useState<string | null>(null);
  const slotRefs = useRef(new Map<string, HTMLDivElement>());
  const keyboardActivation = useRef(false);

  const layout = useMemo(() => layoutFlow(steps), [steps]);
  const marks = useMemo(() => flowMarks(steps, run), [run, steps]);
  const { viewportRef, zoom, setZoom, fit } = useFlowZoom(layout.width, layout.height);

  // Something chosen in the outline may be off screen here.
  const selectedKey = layout.nodes.find((node) => isSelected(node, selection))?.key;
  useEffect(() => {
    if (!selectedKey) return;
    viewportRef.current?.querySelector(`[data-flow-key="${CSS.escape(selectedKey)}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [selectedKey, viewportRef]);

  function removeNode(node: FlowNode): void {
    if (node.kind === 'path') void remove.removePath(node.stepId!, node.pathId!);
    else if (node.kind !== 'trigger') void remove.removeStep(node.stepId!);
  }

  function canRemove(node: FlowNode): boolean {
    if (node.kind === 'trigger' || node.kind === 'join' || node.pathId === OTHERWISE) return false;
    if (node.kind !== 'path') return true;
    const decision = findStep(steps, node.stepId!);
    return decision?.kind === 'decision' && decision.paths.length > MIN_DECISION_PATHS;
  }

  function placeAfter(node: FlowNode): { list: StepListRef; index: number } | null {
    if (node.kind === 'trigger') return { list: ROOT_STEPS, index: 0 };
    if (node.kind === 'path') return { list: { kind: 'path', stepId: node.stepId!, pathId: node.pathId! }, index: 0 };
    const place = locateStep(steps, node.stepId!);
    return place && { list: place.list, index: place.index + 1 };
  }

  function menuEntries(node: FlowNode): MenuEntry[] {
    const place = placeAfter(node);
    const entries: MenuEntry[] = [];
    if (place) {
      entries.push({
        id: 'add-after',
        label: 'Add step after',
        icon: <Plus />,
        // This menu keeps the focus until it has closed, and a new wait wants it for its time.
        children: addStepEntries((step) => requestAnimationFrame(() => addStep(place.list, place.index, step))),
      });
    }
    if (node.kind !== 'trigger' && node.kind !== 'path' && node.kind !== 'join') {
      entries.push({ id: 'duplicate', label: 'Duplicate', icon: <Copy />, onSelect: () => {
        focusDuplicatedStep(viewportRef.current, duplicateStep(node.stepId!));
      } });
    }
    if (canRemove(node)) entries.push({ separator: true }, { id: 'remove', label: 'Remove', icon: <Trash />, danger: true, onSelect: () => removeNode(node) });
    return entries;
  }

  function handleFlowKeyDown(event: KeyboardEvent<HTMLDivElement>): void {
    const target = event.target;
    if (event.defaultPrevented || event.nativeEvent.isComposing || event.key === 'Dead'
      || event.getModifierState('AltGraph') || !(target instanceof HTMLElement)
      || !event.currentTarget.contains(target)) return;
    const focusedButton = target.closest<HTMLElement>('[data-flow-key]');
    if (target !== event.currentTarget && target !== focusedButton) return;
    const node = focusedButton ? layout.nodes.find((item) => item.key === focusedButton.dataset.flowKey)
      : layout.nodes.find((item) => isSelected(item, selection));
    const plain = !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey;
    const primary = hasPrimaryModifier(event, castApi.platform === 'darwin' ? 'darwin' : 'other');
    const key = event.key.toLowerCase();
    function consume(): void {
      event.preventDefault();
      event.stopPropagation();
      const command = menuCommandForEvent(event.nativeEvent);
      if (command) menuCommandClaimRegistry.claim(command);
    }

    // Modified activation keys must never click a card.
    if (focusedButton && (event.key === ' ' || event.key === 'Enter') && !plain) {
      consume();
      return;
    }
    if (focusedButton && (event.key === ' ' || event.key === 'Enter')) {
      keyboardActivation.current = true;
      queueMicrotask(() => { keyboardActivation.current = false; });
      return;
    }
    if (plain && (key === 'delete' || key === 'backspace')) {
      consume();
      if (!event.repeat && !isRunning && node && canRemove(node)) removeNode(node);
      return;
    }
    if (primary && !event.altKey && !event.shiftKey && key === 'd') {
      consume();
      if (!event.repeat && !isRunning && node && node.kind !== 'trigger' && node.kind !== 'path' && node.kind !== 'join') {
        focusDuplicatedStep(event.currentTarget, duplicateStep(node.stepId!));
      }
      return;
    }
    if (!plain || !['a', 't', 'f'].includes(key)) return;
    consume();
    if (event.repeat || isRunning) return;
    if (key === 't') {
      select({ kind: 'trigger' });
      viewportRef.current?.querySelector<HTMLButtonElement>('[data-flow-key="trigger"]')?.focus();
    } else if (key === 'f') {
      fit();
    } else {
      const place = node ? placeAfter(node) : { list: ROOT_STEPS, index: steps.length };
      const slot = place && layout.slots.find((item) => item.index === place.index && JSON.stringify(item.list) === JSON.stringify(place.list));
      if (!slot) return;
      slotRefs.current.get(slot.key)?.querySelector<HTMLButtonElement>('button')?.focus();
      setOpenSlot(slot.key);
    }
  }

  const buttonProps = (node: FlowNode) => ({
    'data-flow-key': node.key,
    'data-flow-kind': node.kind,
    'data-flow-step-id': node.stepId,
    'data-flow-path-id': node.pathId,
    selected: isSelected(node, selection) || node.key === editingKey,
    mark: marks.get(node.key) ?? 'idle',
    ref: node.key === editingKey ? setEditedLabel : undefined,
    onClick: () => {
      select(selectionOf(node));
      if (!keyboardActivation.current && !isRunning && (node.kind === 'wait' || (node.kind === 'path' && node.pathId !== OTHERWISE))) editLabel(node.key);
    },
    onContextMenu: (event: MouseEvent) => {
      event.preventDefault();
      if (isRunning) return;
      select(selectionOf(node));
      setMenuNode(node);
      menu.show(event);
    },
  });

  return (
    <div className="flex size-full min-h-0 flex-col">
      <SessionLockLine controls="automation" className="shrink-0 border-b border-primary px-4 py-2" />
      {/* eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- The focusable flow panel owns shortcuts for its cards. */}
      <div className="@container relative min-h-0 flex-1 overflow-hidden"
        data-ui-region="automation-flow" data-shortcut-panel="flow" tabIndex={-1} role="group" aria-label="Automation flow"
        onKeyDown={handleFlowKeyDown}>
        <ScrollArea orientation="both" aria-label={`${automation.name} steps`} className="size-full" viewportRef={viewportRef} viewportClassName="*:min-h-full *:min-w-full *:flex">
          {/* eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- clicking the empty canvas clears the selection, and Escape does the same */}
          <div
            className="flex min-w-max flex-1 justify-center pt-7 @max-[50rem]:pt-16 bg-[radial-gradient(circle,var(--border-color-secondary)_1px,transparent_1px)]"
            style={{ backgroundSize: `${DOTS * zoom}px ${DOTS * zoom}px`, paddingInline: SIDE, paddingBottom: BOTTOM }}
            onClick={(event) => {
              // Menus opened from here live elsewhere on the page but still bubble through React.
              const target = event.target as Element;
              if (event.currentTarget.contains(target) && !target.closest('button')) select(null);
            }}
          >
            <div className="relative shrink-0" style={{ width: layout.width * zoom, height: layout.height * zoom }}>
              <div className="absolute left-0 top-0 origin-top-left" style={{ width: layout.width, height: layout.height, transform: zoom === 1 ? undefined : `scale(${zoom})` }}>
                <FlowLines layout={layout} marks={marks} isRunning={isRunning} />
                {layout.nodes.map((node) => (
                  <FlowPart key={node.key} node={node} automationBindings={bindings.filter((binding) => binding.targetType === 'automation' && binding.targetId === automation.id)} button={buttonProps(node)} />
                ))}
                {!isRunning && layout.slots.map((slot) => (
                  <div key={slot.key} ref={(element) => {
                    if (element) slotRefs.current.set(slot.key, element);
                    else slotRefs.current.delete(slot.key);
                  }} className="absolute -translate-x-1/2 -translate-y-1/2" style={{ left: slot.x, top: slot.y }}>
                    <AddStepMenu alwaysShown={slot.open} open={openSlot === slot.key}
                      onOpenChange={(open) => setOpenSlot((current) => open ? slot.key : current === slot.key ? null : current)}
                      onAdd={(step) => addStep(slot.list, slot.index, step)} />
                  </div>
                ))}
              </div>
            </div>
          </div>
        </ScrollArea>
        <RunControls />
        <FlowZoom zoom={zoom} onZoom={setZoom} onFit={fit} />
        <PointContextMenu open={menu.open} position={menu.position} entries={menuNode ? menuEntries(menuNode) : []} label="Step" onClose={menu.close} />
        {editingKey && editedLabel && <LabelPopover key={editingKey} labelKey={editingKey} anchor={editedLabel} node={layout.nodes.find((node) => node.key === editingKey)} />}
      </div>
    </div>
  );
}

function FlowLines({ layout, marks, isRunning }: { layout: ReturnType<typeof layoutFlow>; marks: ReturnType<typeof flowMarks>; isRunning: boolean }) {
  // A run hides the + at each open end, so the line to it goes too.
  const lines = isRunning ? layout.lines.filter((line) => line.to !== null || !layout.slots.some((slot) => slot.open && line.key.startsWith(`${slot.key}:`))) : layout.lines;
  const travelled = lines.filter((line) => isLineTravelled(line, marks));
  return (
    <svg aria-hidden="true" width={layout.width} height={layout.height} className="pointer-events-none absolute left-0 top-0 overflow-visible" fill="none" stroke="currentColor" strokeWidth={1.5}>
      <g className="text-tertiary">{lines.map((line) => <path key={line.key} d={linePath(line)} />)}</g>
      {/* Lines share their first stretch, so the lit ones go on top. */}
      <g className="text-brand">{travelled.map((line) => <path key={line.key} d={linePath(line)} />)}</g>
    </svg>
  );
}

interface FlowPartProps {
  node: FlowNode;
  automationBindings: ReturnType<typeof useAutomation>['state']['bindings'];
  button: {
    'data-flow-key': string;
    'data-flow-kind': FlowNode['kind'];
    'data-flow-step-id': string | undefined;
    'data-flow-path-id': string | undefined;
    selected: boolean;
    mark: NonNullable<ReturnType<ReturnType<typeof flowMarks>['get']>>;
    ref: ((element: HTMLButtonElement | null) => void) | undefined;
    onClick: () => void;
    onContextMenu: (event: MouseEvent) => void;
  };
}

function FlowPart({ node, automationBindings, button }: FlowPartProps) {
  const { state: { steps, run } } = useAutomationEditorScreen();
  const content = useProjectContent();
  const { describeSource } = useTriggerSources();
  const step = node.stepId ? findStep(steps, node.stepId) : null;

  if (node.kind === 'trigger') {
    const [first, ...others] = automationBindings;
    const more = others.length > 0 ? ` and ${others.length} more` : '';
    return (
      <div className="absolute -translate-x-1/2" style={{ left: node.x, top: node.y, width: FLOW_TRIGGER_WIDTH }}>
        <FlowCard
          {...button}
          kind="trigger"
          icon={<TriggerIcon />}
          action={first ? whenText(first.triggerType) : 'Starts when'}
          target={first ? `${describeSource(first)}${more}` : 'Choose a trigger'}
        />
      </div>
    );
  }
  if (!step) return null;

  if (step.kind === 'cue') {
    const { action, target, needsTarget } = describeCueLines({ kind: step.cueKind, payload: step.payload }, content);
    const result = run?.steps[step.id];
    return (
      <div className="absolute -translate-x-1/2" style={{ left: node.x, top: node.y, width: FLOW_CARD_WIDTH }}>
        <FlowCard {...button} kind="cue" icon={<StepIcon step={step} />} action={action} target={target} needsTarget={needsTarget} error={result?.status === 'failed' ? result.error : undefined} />
      </div>
    );
  }
  if (node.kind === 'decision') {
    return (
      <div className="absolute -translate-x-1/2" style={{ left: node.x, top: node.y, width: FLOW_CARD_WIDTH }}>
        <FlowCard {...button} kind="decision" icon={<DecisionIcon />} action={STEP_WORDS.decision} target={STEP_WORDS.decisionCheck} />
      </div>
    );
  }

  const position = { left: node.x, top: node.y, height: FLOW_LABEL_HEIGHT };
  if (step.kind === 'wait') {
    const result = run?.steps[step.id];
    const endsAt = result?.status === 'running' ? result.endsAt : undefined;
    return <div className="absolute -translate-x-1/2" style={position}><WaitLabel button={button} durationMs={step.durationMs} endsAt={endsAt} /></div>;
  }
  if (node.kind === 'path' && step.kind === 'decision') {
    const path = step.paths.find((candidate) => candidate.id === node.pathId);
    return <div className="absolute -translate-x-1/2" style={position}><FlowLabel {...button} kind="path" text={path ? describePath(path.when) : STEP_WORDS.otherwise} /></div>;
  }
  return <div className="absolute -translate-x-1/2" style={position}><FlowLabel {...button} kind="step" icon={<ParallelIcon />} text={node.kind === 'join' ? STEP_WORDS.join : STEP_WORDS.parallel} /></div>;
}

function whenText(triggerType: keyof typeof TRIGGER_WHEN): string {
  const when = TRIGGER_WHEN[triggerType];
  return `When ${triggerType === 'app.startup' ? when : when.charAt(0).toLowerCase() + when.slice(1)}`;
}

function WaitLabel({ button, durationMs, endsAt }: { button: FlowPartProps['button']; durationMs: number; endsAt: number | undefined }) {
  const now = useNow(endsAt !== undefined);
  return <FlowLabel {...button} kind="step" icon={<WaitIcon />} text={endsAt === undefined ? formatWait(durationMs) : formatRemaining(endsAt - now)} />;
}

/** The same fields as the property panel, right beside the label they change. */
function LabelPopover({ labelKey, anchor, node }: { labelKey: string; anchor: HTMLButtonElement; node: FlowNode | undefined }) {
  const { state: { steps }, actions: { editLabel, updateWait, updatePath } } = useAutomationEditorScreen();
  const step = node?.stepId ? findStep(steps, node.stepId) : null;
  const path = step?.kind === 'decision' ? step.paths.find((candidate) => candidate.id === node?.pathId) : undefined;
  if (step?.kind !== 'wait' && !path) return null;

  return (
    <Popover.Root
      open
      anchor={anchor}
      onOpenChange={(open) => {
        // A click on another label opens that one first, and this close must not undo it.
        if (!open) editLabel((current) => (current === labelKey ? null : current));
      }}
    >
      <Popover.Content placement="right" offset={8} className="max-w-none p-2">
        {/* eslint-disable-next-line jsx-a11y/no-static-element-interactions -- listens for Enter bubbling from the fields, which closes the popover */}
        <div
          className={step?.kind === 'wait' ? 'w-52' : path?.when.kind === 'between' ? 'w-80' : 'w-60'}
          onKeyDown={(event) => { if (event.key === 'Enter' && (event.target as Element).tagName === 'INPUT') editLabel(null); }}
        >
          {/* eslint-disable jsx-a11y/no-autofocus -- the popover opens on a click, to type in */}
          {step?.kind === 'wait' && <WaitFields autoFocus durationMs={step.durationMs} onChange={(ms) => updateWait(step.id, ms)} />}
          {step?.kind === 'decision' && path && <PathFields autoFocus when={path.when} onChange={(when) => updatePath(step.id, path.id, when)} />}
          {/* eslint-enable jsx-a11y/no-autofocus */}
        </div>
      </Popover.Content>
    </Popover.Root>
  );
}

/** Zoom from the buttons, a pinch or Cmd and the wheel, keeping the middle of the view where it is. */
function useFlowZoom(width: number, height: number) {
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const [zoom, setZoomState] = useState(1);
  const drawnZoomRef = useRef(1);

  const setZoom = useCallback((next: number | ((zoom: number) => number)) => {
    setZoomState((current) => clampZoom(typeof next === 'function' ? next(current) : next));
  }, []);

  useLayoutEffect(() => {
    const viewport = viewportRef.current;
    const change = zoom / drawnZoomRef.current;
    drawnZoomRef.current = zoom;
    if (!viewport || change === 1) return;
    viewport.scrollLeft = (viewport.scrollLeft + viewport.clientWidth / 2) * change - viewport.clientWidth / 2;
    viewport.scrollTop = (viewport.scrollTop + viewport.clientHeight / 2) * change - viewport.clientHeight / 2;
  }, [zoom]);

  // Opens with the whole width in view, so no branch starts off screen.
  const openingWidthRef = useRef(width);
  useLayoutEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport || viewport.clientWidth === 0) return;
    const fitting = Math.min(1, Math.max(0.5, (viewport.clientWidth - SIDE * 2) / openingWidthRef.current));
    drawnZoomRef.current = fitting;
    setZoomState(fitting);
    viewport.scrollLeft = (openingWidthRef.current * fitting + SIDE * 2 - viewport.clientWidth) / 2;
  }, []);

  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    function onWheel(event: WheelEvent): void {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      setZoom((current) => current * Math.exp(-event.deltaY * 0.01));
    }
    // React listens passively, which cannot stop the page from zooming as well.
    viewport.addEventListener('wheel', onWheel, { passive: false });
    return () => viewport.removeEventListener('wheel', onWheel);
  }, [setZoom]);

  const fit = useCallback(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    setZoom(Math.min(1, (viewport.clientWidth - SIDE * 2) / width, (viewport.clientHeight - topSpace(viewport.clientWidth) - BOTTOM) / height));
  }, [height, setZoom, width]);

  return { viewportRef, zoom, setZoom, fit };
}
