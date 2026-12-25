import { useRef, useState } from 'react';
import type { AgentConfig } from '@lumacast/agent-model';
import { Textarea } from '@lumacast/ui';
import { useAgentApp } from '../app';
import { ErrorLine, SettingSection } from './setting-parts';
import { useTask, type ChangeConfig } from './use-assistant-settings';

export function InstructionsSection({ config, changeConfig }: { config: AgentConfig; changeConfig: ChangeConfig }) {
  const { bridge, copy } = useAgentApp();
  // `null` when nothing here is unsaved. A failed save keeps the text, so leaving the field again retries it.
  const [draft, setDraft] = useState<string | null>(null);
  const sending = useRef<string | null>(null);
  const { error, run } = useTask();

  async function handleBlur() {
    if (draft === null || draft === sending.current) return;
    if (sending.current === null && draft === config.instructions) {
      setDraft(null);
      return;
    }
    const instructions = draft;
    sending.current = instructions;
    const saved = await run(() => changeConfig(() => bridge.agentUpdateConfig({ instructions })));
    if (sending.current === instructions) sending.current = null;
    if (saved) setDraft((current) => (current === instructions ? null : current));
  }

  return (
    <SettingSection title="Instructions" description={copy.instructions}>
      <Textarea
        aria-label="Instructions"
        rows={3}
        value={draft ?? config.instructions}
        onValueChange={setDraft}
        onBlur={() => void handleBlur()}
        placeholder={copy.instructionsPlaceholder}
      />
      <ErrorLine>{error}</ErrorLine>
    </SettingSection>
  );
}
