import { InspectorField, Select, TextField, Textarea } from '@lumacast/ui';
import { FieldInput } from '@renderer/components/form/field';
import { Section } from '@renderer/components/layout/inspector-section';
import { useAutomation } from '../../features/automation';
import { parseNumber } from '@renderer/utils/slides';
import { useMacroEditorScreen } from './screen-context';
import type { OnScopeExit, ScopeLevel } from '@lumacast/automation';

export function MacroInspector() {
  const {
    state: { currentMacro, pendingName, pendingDescription },
    actions: { updateMacroName, updateMacroDescription },
  } = useMacroEditorScreen();
  const { actions: { updateMacroFields } } = useAutomation();
  if (!currentMacro) return null;

  const macroId = currentMacro.id;
  const loopEnabled = currentMacro.loopEnabled;

  return (
    <>
      <Section.Root>
        <Section.Body>
          <InspectorField label="Name">
            <TextField value={pendingName} onValueChange={updateMacroName} />
          </InspectorField>
          <Textarea
            value={pendingDescription}
            onValueChange={updateMacroDescription}
            placeholder="Description"
            aria-label="Description"
            rows={3}
          />
        </Section.Body>
      </Section.Root>
      <Section.Root id="scope">
        <Section.Header>Scope & lifecycle</Section.Header>
        <Section.Body>
          {/* updateMacroFields → updateMacro rejects when the macro no longer exists (#214); mutatePatch has already reported the failure (#221), so absorb the rethrow here. */}
          <InspectorField label="Scope">
            <Select
              value={currentMacro.scopeLevel}
              onValueChange={(value) => { void updateMacroFields(macroId, { scopeLevel: value as ScopeLevel }).catch(() => undefined); }}
            >
              <Select.Option value="global" selectedLabel="Global">Global (runs until cancelled)</Select.Option>
              <Select.Option value="item" selectedLabel="Item">Item (stops when leaving the item)</Select.Option>
              <Select.Option value="slide" selectedLabel="Slide">Slide (stops when leaving the slide)</Select.Option>
            </Select>
          </InspectorField>
          {currentMacro.scopeLevel !== 'global' && (
            <InspectorField label="On scope exit">
              <Select
                value={currentMacro.onScopeExit}
                onValueChange={(value) => { void updateMacroFields(macroId, { onScopeExit: value as OnScopeExit }).catch(() => undefined); }}
              >
                <Select.Option value="cancel" selectedLabel="Cancel">Cancel pending work</Select.Option>
                <Select.Option value="revert" selectedLabel="Revert">Revert (undo effects)</Select.Option>
                <Select.Option value="none">Keep running</Select.Option>
              </Select>
            </InspectorField>
          )}
        </Section.Body>
      </Section.Root>
      <Section.Root id="looping">
        <Section.Header>Looping</Section.Header>
        <Section.Body>
          {/* updateMacroFields → updateMacro rejects when the macro no longer exists (#214); mutatePatch has already reported the failure (#221), so absorb the rethrow here. */}
          <InspectorField label="Loop">
            <Select
              value={loopEnabled ? 'on' : 'off'}
              onValueChange={(value) => { void updateMacroFields(macroId, { loopEnabled: value === 'on' }).catch(() => undefined); }}
            >
              <Select.Option value="off">Run once</Select.Option>
              <Select.Option value="on">Repeat</Select.Option>
            </Select>
          </InspectorField>
          {loopEnabled && (
            <InspectorField label="Max loops">
              <FieldInput
                type="number"
                min={1}
                placeholder="Until stopped"
                value={currentMacro.loopCount ?? ''}
                onChange={(value) => {
                  const trimmed = value.trim();
                  if (trimmed === '') { void updateMacroFields(macroId, { loopCount: null }).catch(() => undefined); return; }
                  const parsed = parseNumber(value, currentMacro.loopCount ?? 1);
                  void updateMacroFields(macroId, { loopCount: Number.isFinite(parsed) ? Math.max(1, Math.round(parsed)) : null }).catch(() => undefined);
                }}
              />
            </InspectorField>
          )}
        </Section.Body>
      </Section.Root>
    </>
  );
}
