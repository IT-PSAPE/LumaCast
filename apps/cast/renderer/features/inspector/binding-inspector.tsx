import type { ClockFormat, TextBinding, TextBindingKind, TextElementPayload } from '@lumacast/composition';
import { useEffect, useRef } from 'react';
import { Button, InspectorField, InspectorSection, Label, Select } from '@lumacast/ui';
import { useElements } from '@renderer/contexts/canvas/canvas-context';
import { useTimers } from '@renderer/contexts/timers/timers-context';

export type TextLinkSurface = 'overlay' | 'stage';

/** The Text link section of a text element: what live value its text shows. */
export function BindingInspector({ surface }: { surface: TextLinkSurface }) {
  const { selectedElement, elementPayloadDraft, setElementPayloadDraft } = useElements();
  const { timers, readings, createTimer } = useTimers();
  const targetId = selectedElement?.type === 'text' ? selectedElement.id : null;
  const targetRef = useRef(targetId);
  targetRef.current = targetId;
  useEffect(() => {
    targetRef.current = targetId;
    return () => { targetRef.current = null; };
  }, [targetId]);

  if (!selectedElement || !elementPayloadDraft || selectedElement.type !== 'text') return null;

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
    try {
      const created = await createTimer();
      if (!created || targetRef.current !== targetId) return;
      setElementPayloadDraft((current) => {
        if (!current || !('text' in current)) return current;
        const currentBinding = current.binding;
        if (currentBinding?.kind !== 'timer' || (currentBinding.timerId ?? null) !== (binding.timerId ?? null)) return current;
        return { ...current, binding: { ...currentBinding, timerId: created.id } };
      });
    } catch {
      // Timer creation reports failures through the mutation layer.
    }
  }

  function handleClockFormatChange(value: string) {
    if (binding?.kind !== 'clock') return;
    updateBinding({ ...binding, clockFormat: value as ClockFormat });
  }

  const hasLinkedTimer = binding?.kind === 'timer' && Boolean(binding.timerId);
  const linkedReading = binding?.kind === 'timer' && binding.timerId ? readings[binding.timerId] : undefined;

  return (
    <InspectorSection id="text-link">
      <InspectorSection.Header>Text link</InspectorSection.Header>
      <InspectorSection.Body>
        <InspectorField label="Link to">
          <Select value={selectedKind} onValueChange={handleKindChange} className="w-full">
            <Select.Option value="none">None (static text)</Select.Option>
            <Select.Option value="timer">Timer</Select.Option>
            <Select.Option value="clock">Clock (system time)</Select.Option>
            <Select.Option value="current-slide-text">Current slide text</Select.Option>
            <Select.Option value="next-slide-text">Next slide text</Select.Option>
            <Select.Option value="slide-notes">Slide notes</Select.Option>
            {(surface === 'stage' || selectedKind === 'stage-message') && <Select.Option value="stage-message">Stage message</Select.Option>}
          </Select>
        </InspectorField>

        {binding?.kind === 'timer' && (
          <>
            <InspectorField label="Timer">
              <Select value={binding.timerId ?? ''} onValueChange={handleTimerChange} className="w-full">
                {[{ value: '', label: 'Choose a timer' }, ...timers.map((timer) => ({ value: timer.id, label: timer.name }))].map((option) => <Select.Option key={String(option.value)} value={option.value}>{option.label}</Select.Option>)}
              </Select>
            </InspectorField>
            <InspectorSection.Row>
              {hasLinkedTimer && (
                <>
                  <Label.sm tone="muted" className="w-20 shrink-0">Reading</Label.sm>
                  <span className="min-w-0 flex-1 truncate font-mono text-label-sm tabular-nums text-primary">
                    {linkedReading?.text ?? '--:--'}
                  </span>
                </>
              )}
              <Button onClick={() => { void handleNewTimer(); }} fullWidth={!hasLinkedTimer} className="shrink-0">
                New timer
              </Button>
            </InspectorSection.Row>
          </>
        )}

        {binding?.kind === 'clock' && (
          <InspectorField label="Format">
            <Select value={binding.clockFormat ?? '12h'} onValueChange={handleClockFormatChange} className="w-full">
              <Select.Option value="12h">12-hour (1:23 PM)</Select.Option>
              <Select.Option value="12h-seconds">12-hour with seconds (1:23:45 PM)</Select.Option>
              <Select.Option value="24h">24-hour (13:23)</Select.Option>
              <Select.Option value="24h-seconds">24-hour with seconds (13:23:45)</Select.Option>
            </Select>
          </InspectorField>
        )}

        {binding?.kind === 'stage-message' && (
          <Label.sm tone="muted">
            Shows what you send from the message bar. Hidden while there is no message, and never shown to the audience.
          </Label.sm>
        )}

        {(binding?.kind === 'current-slide-text' || binding?.kind === 'next-slide-text' || binding?.kind === 'slide-notes') && (
          <Label.sm tone="muted">
            This element will display the live value when the output is connected to a presentation. In the editor, a placeholder is shown.
          </Label.sm>
        )}
      </InspectorSection.Body>
    </InspectorSection>
  );
}
