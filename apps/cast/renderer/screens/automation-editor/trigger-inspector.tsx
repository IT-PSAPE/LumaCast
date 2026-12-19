import { useState, type ReactNode } from 'react';
import type { TriggerType } from '@lumacast/automation';
import type { Id } from '@lumacast/kernel';
import { Body, Button, InspectorField, InspectorSection, Label, Plus, Select, X } from '@lumacast/ui';
import { useNavigationState } from '@renderer/contexts/navigation-context';
import { useAutomation } from '../../features/automation';
import { useAutomationEditorScreen } from './screen-context';
import { TRIGGER_WHEN } from './step-text';
import { useTriggerSources } from './use-trigger-sources';

const TRIGGER_WORDS: Record<TriggerType, string> = {
  'slide.take': 'Take',
  'slide.activate': 'Activate',
  'slide.exit': 'Exit',
  'app.startup': 'Startup',
};

const TRIGGER_TYPES = Object.keys(TRIGGER_WHEN) as TriggerType[];

/** What starts an automation, one row each. `empty` shows when nothing does. */
export function TriggerList({ automationId, empty }: { automationId: Id; empty: ReactNode }) {
  const { actions: { getBindingsForAutomation, deleteBinding } } = useAutomation();
  const { describeSource } = useTriggerSources();
  const bindings = getBindingsForAutomation(automationId);
  if (bindings.length === 0) return empty;
  return bindings.map((binding) => (
    <div key={binding.id} className="flex min-h-control-md items-center gap-2 rounded-control bg-tertiary pl-3 pr-1">
      <Label.sm tone="primary" className="min-w-0 truncate">{describeSource(binding)}</Label.sm>
      <Body.sm tone="muted" className="shrink-0">{TRIGGER_WORDS[binding.triggerType]}</Body.sm>
      {/* deleteBinding rejects when the binding is already gone (#214); mutatePatch has already reported it (#221). */}
      <Button.Icon variant="ghost" size="sm" label="Remove trigger" className="ml-auto" onClick={() => { void deleteBinding(binding.id).catch(() => undefined); }}>
        <X />
      </Button.Icon>
    </div>
  ));
}

function AddTrigger({ automationId }: { automationId: Id }) {
  const { actions: { createBinding, getBindingsForAutomation } } = useAutomation();
  const { items } = useTriggerSources();
  const { currentItemRef } = useNavigationState();
  // However a slide goes live, it is activated. Only the Take command also takes it.
  const [triggerType, setTriggerType] = useState<TriggerType>('slide.activate');
  const [chosenItemId, setChosenItemId] = useState<Id | null>(null);
  const [chosenSlideId, setChosenSlideId] = useState<Id | null>(null);

  const startup = triggerType === 'app.startup';
  const openItemId = items.find((item) => item.id === currentItemRef?.id)?.id ?? null;
  const item = items.find((candidate) => candidate.id === (chosenItemId ?? openItemId)) ?? null;
  const slideId = item && chosenSlideId && item.slideIds.includes(chosenSlideId) ? chosenSlideId : item?.slideIds[0] ?? null;
  const sourceId = startup ? null : slideId;
  const isComplete = startup || sourceId !== null;
  const exists = getBindingsForAutomation(automationId).some((binding) => binding.triggerType === triggerType && binding.sourceId === sourceId);

  return (
    <InspectorSection id="add-trigger">
      <InspectorSection.Header>Add a trigger</InspectorSection.Header>
      <InspectorSection.Body>
        <InspectorField label="When">
          <Select value={triggerType} onValueChange={setTriggerType}>
            {TRIGGER_TYPES.map((type) => <Select.Option key={type} value={type}>{TRIGGER_WHEN[type]}</Select.Option>)}
          </Select>
        </InspectorField>
        {!startup && (
          <>
            <InspectorField label="Item">
              <Select value={item?.id ?? ''} onValueChange={(id) => { setChosenItemId(id); setChosenSlideId(null); }} placeholder="Choose an item">
                {items.map((candidate) => <Select.Option key={candidate.id} value={candidate.id}>{candidate.name}</Select.Option>)}
              </Select>
            </InspectorField>
            <InspectorField label="Slide">
              <Select value={slideId ?? ''} onValueChange={setChosenSlideId} disabled={!item}>
                {item?.slideIds.map((id, index) => <Select.Option key={id} value={id}>{`Slide ${index + 1}`}</Select.Option>)}
              </Select>
            </InspectorField>
          </>
        )}
        <Button
          fullWidth
          disabled={!isComplete || exists}
          // createBinding rejects when the automation or slide is gone (#214); mutatePatch has already reported it (#221).
          onClick={() => { void createBinding({ triggerType, sourceId, targetType: 'automation', targetId: automationId }).catch(() => undefined); }}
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
