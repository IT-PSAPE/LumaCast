import { useState, type ReactNode } from 'react';
import { clockSettings, triggerProblem, type ClockSettings, type TriggerBinding, type TriggerType } from '@lumacast/automation';
import type { Id } from '@lumacast/kernel';
import { Body, Button, Input, InspectorField, InspectorSection, Label, Plus, Select, ToggleGroup, X } from '@lumacast/ui';
import { useNavigationState } from '@renderer/contexts/navigation-context';
import { useProjectContent } from '@renderer/contexts/use-project-content';
import { useDurationDraft } from '@renderer/hooks/use-duration-draft';
import { useAutomation } from '../../features/automation';
import { ChoiceField } from './choice-field';
import { TimeField } from './path-fields';
import { useAutomationEditorScreen } from './screen-context';
import { SlideFields } from './slide-fields';
import { TRIGGER_GROUPS, TRIGGER_WHEN, triggerWord, WEEKDAYS, weekdayName } from './step-text';
import { useTriggerSources } from './use-trigger-sources';

/** What starts an automation, one row each. `empty` shows when nothing does. */
export function TriggerList({ automationId, empty }: { automationId: Id; empty: ReactNode }) {
  const { actions: { getBindingsForAutomation, deleteBinding } } = useAutomation();
  const { describeSource } = useTriggerSources();
  const bindings = getBindingsForAutomation(automationId);
  if (bindings.length === 0) return empty;
  return bindings.map((binding) => (
    <div key={binding.id} className="flex min-h-control-md items-center gap-2 rounded-control bg-tertiary pl-3 pr-1">
      <Label.sm tone="primary" className="min-w-0 truncate">{describeSource(binding)}</Label.sm>
      <Body.sm tone="muted" className="shrink-0">{triggerWord(binding)}</Body.sm>
      {/* deleteBinding rejects when the binding is already gone (#214); mutatePatch has already reported it (#221). */}
      <Button.Icon variant="ghost" size="sm" label="Remove trigger" className="ml-auto" onClick={() => { void deleteBinding(binding.id).catch(() => undefined); }}>
        <X />
      </Button.Icon>
    </div>
  ));
}

/** What each kind of source is called above its choices. */
const SOURCE_FIELDS: Partial<Record<TriggerType, { label: string; prompt?: string }>> = {
  'item.live': { label: 'Item', prompt: 'Choose an item' },
  'item.exit': { label: 'Item', prompt: 'Choose an item' },
  'overlay.shown': { label: 'Overlay', prompt: 'Choose an overlay' },
  'overlay.hidden': { label: 'Overlay', prompt: 'Choose an overlay' },
  'media.started': { label: 'Media', prompt: 'Choose video or audio' },
  'media.ended': { label: 'Media', prompt: 'Choose video or audio' },
  'timer.started': { label: 'Timer', prompt: 'Choose a timer' },
  'timer.reached': { label: 'Timer', prompt: 'Choose a timer' },
  'timer.ended': { label: 'Timer', prompt: 'Choose a timer' },
  'scene.live': { label: 'Scene', prompt: 'Choose a scene' },
  'output.started': { label: 'Output' },
  'output.stopped': { label: 'Output' },
  'output.failed': { label: 'Output' },
  'page.opened': { label: 'Page' },
};

function DurationField({ label, seconds, onChange }: { label: string; seconds: number; onChange: (seconds: number) => void }) {
  const { draft, setDraft, commit, handleKeyDown } = useDurationDraft(seconds, onChange);
  return (
    <InspectorField label={label}>
      <Input aria-label={label} value={draft} onChange={(event) => setDraft(event.target.value)} onBlur={commit} onKeyDown={handleKeyDown} />
    </InspectorField>
  );
}

function ClockFields({ clock, onChange }: { clock: ClockSettings; onChange: (clock: ClockSettings) => void }) {
  return (
    <>
      <InspectorField label="Time">
        <TimeField label="Time" value={clock.time} onChange={(time) => onChange({ ...clock, time })} />
      </InspectorField>
      <InspectorField label="Days">
        <ToggleGroup
          fill
          aria-label="Days"
          value={clock.days.map(String)}
          onValueChange={(days) => onChange({ ...clock, days: WEEKDAYS.filter((day) => days.includes(String(day))) })}
        >
          {WEEKDAYS.map((day) => (
            <ToggleGroup.Button key={day} value={String(day)} label={weekdayName(day, 'long')} className="px-0">{weekdayName(day, 'narrow')}</ToggleGroup.Button>
          ))}
        </ToggleGroup>
      </InspectorField>
      <Body.sm tone="muted">Runs only while LumaCast is open.</Body.sm>
    </>
  );
}

function AddTrigger({ automationId }: { automationId: Id }) {
  const { actions: { createBinding, getBindingsForAutomation } } = useAutomation();
  const { items, sourceChoices } = useTriggerSources();
  const { timers } = useProjectContent();
  const { currentItemRef } = useNavigationState();
  // However a slide goes live, it is activated. Only the Take command also takes it.
  const [triggerType, setTriggerType] = useState<TriggerType>('slide.activate');
  const [chosenItemId, setChosenItemId] = useState<Id | null>(null);
  const [chosenSlideId, setChosenSlideId] = useState<Id | null>(null);
  const [chosenId, setChosenId] = useState<Id | null>(null);
  const [seconds, setSeconds] = useState(60);
  const [clock, setClock] = useState<ClockSettings>({ time: '12:00', days: [...WEEKDAYS] });

  const isSlide = triggerType === 'slide.activate' || triggerType === 'slide.take' || triggerType === 'slide.exit';
  const openItem = items.find((item) => item.id === currentItemRef?.id) ?? null;
  const item = items.find((candidate) => candidate.id === chosenItemId) ?? openItem;
  const slideId = item && chosenSlideId && item.slideIds.includes(chosenSlideId) ? chosenSlideId : item?.slideIds[0] ?? null;

  const field = SOURCE_FIELDS[triggerType];
  const choices = sourceChoices(triggerType);
  // Outputs and pages are always the same few, so the first can stand in. Of anything else, only the open or only one can.
  const usual = field?.prompt && choices.length > 1 ? choices.find(({ value }) => value === openItem?.id) : choices[0];
  const source = choices.find(({ value }) => value === chosenId) ?? usual;

  const sourceId = isSlide ? slideId : source?.value ?? null;
  const config: TriggerBinding['config'] = {
    ...(triggerType === 'clock.time' && clock),
    ...(triggerType === 'timer.reached' && { seconds }),
    ...(triggerType === 'scene.live' && source && { name: source.label }),
  };
  const isComplete = triggerProblem(triggerType, sourceId, config) === null && (!isSlide || sourceId !== null);
  const exists = getBindingsForAutomation(automationId).some((binding) => (
    binding.triggerType === triggerType && binding.sourceId === sourceId && triggerWord(binding) === triggerWord({ triggerType, config })
    && (triggerType !== 'clock.time' || clockSettings(binding.config)?.time === clock.time)
  ));

  return (
    <InspectorSection id="add-trigger">
      <InspectorSection.Header>Add a trigger</InspectorSection.Header>
      <InspectorSection.Body>
        <InspectorField label="When">
          <Select value={triggerType} onValueChange={(type) => { setTriggerType(type); setChosenId(null); }}>
            {TRIGGER_GROUPS.map(({ label, kinds }) => (
              <Select.Group key={label} label={label}>
                {kinds.map((type) => <Select.Option key={type} value={type}>{TRIGGER_WHEN[type]}</Select.Option>)}
              </Select.Group>
            ))}
          </Select>
        </InspectorField>
        {isSlide && <SlideFields items={items} itemId={item?.id ?? null} slideId={slideId} onChange={(id, slide) => { setChosenItemId(id); setChosenSlideId(slide); }} />}
        {field && <ChoiceField {...field} value={source?.value} choices={choices} onChange={setChosenId} />}
        {triggerType === 'timer.reached' && (
          <DurationField label={timers.find(({ id }) => id === sourceId)?.kind === 'elapsed' ? 'Elapsed' : 'Time left'} seconds={seconds} onChange={setSeconds} />
        )}
        {triggerType === 'clock.time' && <ClockFields clock={clock} onChange={setClock} />}
        <Button
          fullWidth
          disabled={!isComplete || exists}
          // createBinding rejects when the automation or slide is gone (#214); mutatePatch has already reported it (#221).
          onClick={() => { void createBinding({ triggerType, sourceId, targetType: 'automation', targetId: automationId, config }).catch(() => undefined); }}
        >
          <Plus className="size-icon-md" />Add trigger
        </Button>
      </InspectorSection.Body>
    </InspectorSection>
  );
}

export function TriggerInspector() {
  const { state: { currentAutomation } } = useAutomationEditorScreen();
  if (!currentAutomation) return null;
  return (
    <>
      <InspectorSection id="triggers">
        <InspectorSection.Header>Triggered by</InspectorSection.Header>
        <InspectorSection.Body>
          <TriggerList automationId={currentAutomation.id} empty={<Body.sm tone="muted">Nothing starts this yet. You can still run it yourself.</Body.sm>} />
        </InspectorSection.Body>
      </InspectorSection>
      <AddTrigger automationId={currentAutomation.id} />
    </>
  );
}
