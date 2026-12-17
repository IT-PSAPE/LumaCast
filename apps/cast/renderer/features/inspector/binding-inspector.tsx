import type { ClockFormat, TextBinding, TextBindingKind, TextElementPayload } from '@lumacast/composition';
import { Label, EmptyState, Button, Select, Field } from '@lumacast/ui';
import { useElements } from '@renderer/contexts/canvas/canvas-context';
import { useTimers } from '@renderer/contexts/timers/timers-context';
import { Section } from '../../components/layout/inspector-section';

export function BindingInspector() {
  const { selectedElement, elementPayloadDraft, setElementPayloadDraft } = useElements();
  const { timers, readings, createTimer } = useTimers();

  if (!selectedElement || !elementPayloadDraft || selectedElement.type !== 'text') {
    return (
      <EmptyState.Root fill>
        <EmptyState.Title>Select a text element to bind it to a live source.</EmptyState.Title>
      </EmptyState.Root>
    );
  }

  const textPayload = elementPayloadDraft as TextElementPayload;
  const binding = textPayload.binding;
  const selectedKind: TextBindingKind | 'none' = binding?.kind ?? 'none';

  function updateBinding(next: TextBinding | undefined) {
    setElementPayloadDraft({ ...textPayload, binding: next });
  }

  function handleKindChange(value: string) {
    if (value === 'none') return updateBinding(undefined);
    const kind = value as TextBindingKind;
    if (kind === 'timer') {
      updateBinding({ kind, timerId: binding?.kind === 'timer' ? binding.timerId : null });
      return;
    }
    if (kind === 'clock') {
      updateBinding({ kind, clockFormat: binding?.kind === 'clock' ? (binding.clockFormat ?? '12h') : '12h' });
      return;
    }
    updateBinding({ kind });
  }

  function handleTimerChange(value: string) {
    if (binding?.kind !== 'timer') return;
    updateBinding({ ...binding, timerId: value === '' ? null : value });
  }

  async function handleNewTimer() {
    if (binding?.kind !== 'timer') return;
    const created = await createTimer();
    if (created) updateBinding({ ...binding, timerId: created.id });
  }

  function handleClockFormatChange(value: string) {
    if (binding?.kind !== 'clock') return;
    updateBinding({ ...binding, clockFormat: value as ClockFormat });
  }

  const hasLinkedTimer = binding?.kind === 'timer' && Boolean(binding.timerId);
  const linkedReading = binding?.kind === 'timer' && binding.timerId ? readings[binding.timerId] : undefined;

  return (
    <fieldset className="m-0 min-w-0 border-0 p-0">
      <Section.Root>
        <Section.Header>
          <Label.sm>Link to</Label.sm>
        </Section.Header>
        <Section.Body>
          <Field labelPlacement="hidden">
            <Field.Label>Text binding</Field.Label>
            <Select
              value={selectedKind}
              onValueChange={handleKindChange}
              className="w-full"
            >
              <Select.Option value="none">None (static text)</Select.Option>
              <Select.Option value="timer">Timer</Select.Option>
              <Select.Option value="clock">Clock (system time)</Select.Option>
              <Select.Option value="current-slide-text">Current slide text</Select.Option>
              <Select.Option value="next-slide-text">Next slide text</Select.Option>
              <Select.Option value="slide-notes">Slide notes</Select.Option>
            </Select>
          </Field>
        </Section.Body>
      </Section.Root>

      {binding?.kind === 'timer' && (
        <Section.Root>
          <Section.Header>
            <Label.sm>Timer</Label.sm>
          </Section.Header>
          <Section.Body>
            <Field labelPlacement="hidden">
              <Field.Label>Timer</Field.Label>
              <Select
                value={binding.timerId ?? ''}
                onValueChange={handleTimerChange}
                className="w-full"
              >
                {[{ value: "", label: 'Choose a timer' }, ...timers.map((timer) => ({ value: timer.id, label: timer.name }))].map((option) => <Select.Option key={String(option.value)} value={option.value}>{option.label}</Select.Option>)}
              </Select>
            </Field>
            <Section.Row>
              {hasLinkedTimer && (
                <span className="min-w-0 flex-1 truncate font-mono text-body-sm tabular-nums text-secondary">
                  {linkedReading?.text ?? '--:--'}
                </span>
              )}
              <Button variant="ghost" onClick={() => { void handleNewTimer(); }} className={hasLinkedTimer ? 'shrink-0' : 'w-full'}>
                New timer
              </Button>
            </Section.Row>
          </Section.Body>
        </Section.Root>
      )}

      {binding?.kind === 'clock' && (
        <Section.Root>
          <Section.Header>
            <Label.sm>Clock format</Label.sm>
          </Section.Header>
          <Section.Body>
            <Field labelPlacement="hidden">
              <Field.Label>Clock format</Field.Label>
              <Select
                value={binding.clockFormat ?? '12h'}
                onValueChange={handleClockFormatChange}
                className="w-full"
              >
                <Select.Option value="12h">12-hour (1:23 PM)</Select.Option>
                <Select.Option value="12h-seconds">12-hour with seconds (1:23:45 PM)</Select.Option>
                <Select.Option value="24h">24-hour (13:23)</Select.Option>
                <Select.Option value="24h-seconds">24-hour with seconds (13:23:45)</Select.Option>
              </Select>
            </Field>
          </Section.Body>
        </Section.Root>
      )}

      {(binding?.kind === 'current-slide-text' || binding?.kind === 'next-slide-text' || binding?.kind === 'slide-notes') && (
        <Section.Root>
          <Section.Body>
            <p className="text-body-sm text-tertiary">
              This element will display the live value when the output is connected to a presentation. In the editor, a placeholder is shown.
            </p>
          </Section.Body>
        </Section.Root>
      )}
    </fieldset>
  );
}
