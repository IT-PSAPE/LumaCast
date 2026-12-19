import { Button, InspectorField, Plus, Select, TextField, Textarea } from '@lumacast/ui';
import { FieldInput } from '@renderer/components/form/field';
import { Section } from '@renderer/components/layout/inspector-section';
import { useAutomation } from '../../features/automation';
import { parseNumber } from '@renderer/utils/slides';
import { useAutomationEditorScreen } from './screen-context';
import { TriggerList } from './trigger-inspector';
import type { OnScopeExit, ScopeLevel } from '@lumacast/automation';

export function AutomationInspector() {
  const {
    state: { currentAutomation, pendingName, pendingDescription },
    actions: { select, updateAutomationName, updateAutomationDescription },
  } = useAutomationEditorScreen();
  const { actions: { updateAutomationFields } } = useAutomation();
  if (!currentAutomation) return null;

  const automationId = currentAutomation.id;
  const loopEnabled = currentAutomation.loopEnabled;

  return (
    <>
      <Section.Root>
        <Section.Body>
          <InspectorField label="Name">
            <TextField value={pendingName} onValueChange={updateAutomationName} />
          </InspectorField>
          <Textarea
            value={pendingDescription}
            onValueChange={updateAutomationDescription}
            placeholder="Description"
            aria-label="Description"
            rows={3}
          />
        </Section.Body>
      </Section.Root>
      <Section.Root id="scope">
        <Section.Header>Scope & lifecycle</Section.Header>
        <Section.Body>
          {/* updateAutomationFields → updateAutomation rejects when the automation no longer exists (#214); mutatePatch has already reported the failure (#221), so absorb the rethrow here. */}
          <InspectorField label="Scope">
            <Select
              value={currentAutomation.scopeLevel}
              onValueChange={(value) => { void updateAutomationFields(automationId, { scopeLevel: value as ScopeLevel }).catch(() => undefined); }}
            >
              <Select.Option value="global" selectedLabel="Global">Global (runs until cancelled)</Select.Option>
              <Select.Option value="item" selectedLabel="Item">Item (stops when leaving the item)</Select.Option>
              <Select.Option value="slide" selectedLabel="Slide">Slide (stops when leaving the slide)</Select.Option>
            </Select>
          </InspectorField>
          {currentAutomation.scopeLevel !== 'global' && (
            <InspectorField label="On scope exit">
              <Select
                value={currentAutomation.onScopeExit}
                onValueChange={(value) => { void updateAutomationFields(automationId, { onScopeExit: value as OnScopeExit }).catch(() => undefined); }}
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
          {/* updateAutomationFields → updateAutomation rejects when the automation no longer exists (#214); mutatePatch has already reported the failure (#221), so absorb the rethrow here. */}
          <InspectorField label="Loop">
            <Select
              value={loopEnabled ? 'on' : 'off'}
              onValueChange={(value) => { void updateAutomationFields(automationId, { loopEnabled: value === 'on' }).catch(() => undefined); }}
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
                value={currentAutomation.loopCount ?? ''}
                onChange={(value) => {
                  const trimmed = value.trim();
                  if (trimmed === '') { void updateAutomationFields(automationId, { loopCount: null }).catch(() => undefined); return; }
                  const parsed = parseNumber(value, currentAutomation.loopCount ?? 1);
                  void updateAutomationFields(automationId, { loopCount: Number.isFinite(parsed) ? Math.max(1, Math.round(parsed)) : null }).catch(() => undefined);
                }}
              />
            </InspectorField>
          )}
        </Section.Body>
      </Section.Root>
      <Section.Root id="triggers">
        <Section.Header>Triggered by</Section.Header>
        <Section.Body>
          <TriggerList
            automationId={automationId}
            empty={<Button fullWidth onClick={() => { select({ kind: 'trigger' }); }}><Plus className="size-icon-md" />Add trigger</Button>}
          />
        </Section.Body>
      </Section.Root>
    </>
  );
}
