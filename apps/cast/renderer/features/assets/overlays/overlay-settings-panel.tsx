import { useEffect, useState } from 'react';
import type { OverlayAnimation } from '@lumacast/composition';
import { FieldInput } from '../../../components/form/field';
import { useWorkbench } from '../../../contexts/workbench-context';
import { Select, Field } from '@lumacast/ui';

export function OverlaySettingsPanel() {
  const { state: { overlayDefaults }, actions: { updateOverlayDefaults } } = useWorkbench();
  const [durationDraft, setDurationDraft] = useState(String(overlayDefaults.durationMs));
  const [autoClearDraft, setAutoClearDraft] = useState(
    overlayDefaults.autoClearDurationMs == null ? '' : String(overlayDefaults.autoClearDurationMs),
  );

  useEffect(() => {
    setDurationDraft(String(overlayDefaults.durationMs));
    setAutoClearDraft(overlayDefaults.autoClearDurationMs == null ? '' : String(overlayDefaults.autoClearDurationMs));
  }, [overlayDefaults.autoClearDurationMs, overlayDefaults.durationMs]);

  function handleAnimationKindChange(value: string) {
    if (value === 'none' || value === 'dissolve' || value === 'fade' || value === 'pulse') {
      updateOverlayDefaults({ animationKind: value });
    }
  }

  function handleDurationBlur() {
    const parsed = Number(durationDraft);
    if (!Number.isFinite(parsed) || parsed < 0) {
      setDurationDraft(String(overlayDefaults.durationMs));
      return;
    }
    updateOverlayDefaults({ durationMs: Math.round(parsed) });
  }

  function handleAutoClearBlur() {
    if (autoClearDraft.trim().length === 0) {
      updateOverlayDefaults({ autoClearDurationMs: null });
      return;
    }
    const parsed = Number(autoClearDraft);
    if (!Number.isFinite(parsed) || parsed < 0) {
      setAutoClearDraft(overlayDefaults.autoClearDurationMs == null ? '' : String(overlayDefaults.autoClearDurationMs));
      return;
    }
    updateOverlayDefaults({ autoClearDurationMs: Math.round(parsed) });
  }

  return (
    <section className="flex flex-col gap-3">
      <header className="flex items-center justify-between gap-3">
        <h2 className="text-sm font-semibold text-primary">Overlay defaults</h2>
      </header>
      <div className="grid gap-4 md:grid-cols-2">
        <Field>
          <Field.Label>Animation</Field.Label>
          <Select
            value={overlayDefaults.animationKind}
            onValueChange={handleAnimationKindChange}
            options={[{ value: 'none' satisfies OverlayAnimation['kind'], label: 'None' }, { value: 'dissolve' satisfies OverlayAnimation['kind'], label: 'Dissolve' }, { value: 'fade' satisfies OverlayAnimation['kind'], label: 'Fade' }, { value: 'pulse' satisfies OverlayAnimation['kind'], label: 'Pulse' }]}
          />
        </Field>
        <FieldInput type="number" label="Transition duration (ms)" value={durationDraft} onChange={setDurationDraft} onBlur={handleDurationBlur} />
        <FieldInput type="number" label="Auto-clear after (ms)" value={autoClearDraft} onChange={setAutoClearDraft} onBlur={handleAutoClearBlur} wide />
      </div>
    </section>
  );
}
