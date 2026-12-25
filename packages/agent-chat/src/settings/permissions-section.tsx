import { useState } from 'react';
import type { AgentConfig, AgentPermissionDecision, AgentPermissionRules, AgentRuleSet } from '@lumacast/agent-model';
import { Accordion, Body, Label, SegmentedControl } from '@lumacast/ui';
import { useAgentApp, useThisComputer } from '../app';
import { ErrorLine, SettingRow, SettingSection } from './setting-parts';
import { useTask, type ChangeConfig } from './use-assistant-settings';

/** No value selects none, for an area whose actions differ. */
function RuleControl({ label, value, onChange }: { label: string; value: AgentPermissionDecision | null; onChange: (decision: AgentPermissionDecision) => void }) {
  return (
    <SegmentedControl aria-label={label} value={value ?? ''} onValueChange={(next) => onChange(next as AgentPermissionDecision)}>
      <SegmentedControl.Label value="auto">Allow</SegmentedControl.Label>
      <SegmentedControl.Label value="ask">Ask</SegmentedControl.Label>
      <SegmentedControl.Label value="deny">Block</SegmentedControl.Label>
    </SegmentedControl>
  );
}

function rulesSentence(decisions: AgentPermissionDecision[]): string {
  const total = decisions.length;
  const asking = decisions.filter((decision) => decision === 'ask').length;
  const blocked = decisions.filter((decision) => decision === 'deny').length;
  const count = `${total} ${total === 1 ? 'action' : 'actions'}.`;
  if (asking === total) return `${count} All ask first.`;
  if (blocked === total) return `${count} All blocked.`;
  if (asking + blocked === 0) return `${count} All allowed.`;
  const parts = [
    ...(asking > 0 ? [`${asking} ${asking === 1 ? 'asks' : 'ask'} first`] : []),
    ...(blocked > 0 ? [`${blocked} ${blocked === 1 ? 'is' : 'are'} blocked`] : []),
  ];
  return `${count} ${parts.join(' and ')}.`;
}

/** Descriptions are written for the assistant and go on to what a call returns; the first sentence says what the action does. */
function firstSentence(description: string): string {
  return /^.*?\.(?=\s+[A-Z]|$)/.exec(description)?.[0] ?? description;
}

export function PermissionsSection({ config, changeConfig }: { config: AgentConfig; changeConfig: ChangeConfig }) {
  const { bridge, rules: agentRules, permissionAreas } = useAgentApp();
  const thisComputer = useThisComputer();
  const [ruleSet, setRuleSet] = useState<AgentRuleSet>('chat');
  const { error, run } = useTask();
  const decisionFor = (actionId: string) => agentRules.permissionFor(config.permissions, ruleSet, actionId);

  function setRules(actionIds: string[], decision: AgentPermissionDecision) {
    const rules: AgentPermissionRules = Object.fromEntries(actionIds.filter((id) => decisionFor(id) !== decision).map((id) => [id, decision]));
    if (Object.keys(rules).length === 0) return;
    void run(() => changeConfig(
      () => bridge.agentSetPermissions({ ruleSet, rules }),
      (current) => ({
        ...current,
        permissions: { ...current.permissions, [ruleSet]: agentRules.apply(ruleSet, current.permissions[ruleSet], rules) },
      }),
    ));
  }

  return (
    <SettingSection title="Permissions" description="What the assistant can do before asking you. Always Allow lasts until you change it here.">
      <div className="flex items-center justify-between gap-3">
        <Body.md tone="primary">Rules for</Body.md>
        <SegmentedControl aria-label="Rules for" value={ruleSet} onValueChange={(next) => setRuleSet(next as AgentRuleSet)}>
          <SegmentedControl.Label value="chat">Your chat</SegmentedControl.Label>
          <SegmentedControl.Label value="apps">{`Apps on ${thisComputer}`}</SegmentedControl.Label>
        </SegmentedControl>
      </div>
      <ErrorLine>{error}</ErrorLine>
      <Accordion>
        {permissionAreas.map((area) => {
          const ids = area.tools.map((tool) => tool.id);
          const decisions = ids.map(decisionFor);
          const shared = decisions.every((decision) => decision === decisions[0]) ? decisions[0] : null;
          return (
            <Accordion.Item key={area.id} value={area.id}>
              <div className="flex items-center gap-2">
                <Accordion.Trigger className="py-3 hover:bg-transparent">
                  <span className="flex min-w-0 flex-col gap-0.5">
                    <Label.md tone="primary">{area.label}</Label.md>
                    <span className="text-body-sm text-tertiary">{rulesSentence(decisions)}</span>
                  </span>
                </Accordion.Trigger>
                <RuleControl label={area.label} value={shared} onChange={(decision) => setRules(ids, decision)} />
              </div>
              <Accordion.Panel className="px-0 pb-2 pl-6">
                {area.tools.map(({ id, title, description }) => (
                  <SettingRow key={id} title={title} support={<Body.sm tone="muted">{firstSentence(description)}</Body.sm>}>
                    <RuleControl label={title} value={decisionFor(id)} onChange={(decision) => setRules([id], decision)} />
                  </SettingRow>
                ))}
              </Accordion.Panel>
            </Accordion.Item>
          );
        })}
      </Accordion>
    </SettingSection>
  );
}
