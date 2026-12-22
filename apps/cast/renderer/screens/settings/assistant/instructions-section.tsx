import { useRef, useState } from 'react';
import type { AgentConfig } from '@lumacast/protocol';
import { Textarea } from '@lumacast/ui';
import { castApi } from '@renderer/runtime/cast-gateway';
import { ErrorLine, SettingSection } from './setting-parts';
import { useTask, type ChangeConfig } from './use-assistant-settings';

export function InstructionsSection({ config, changeConfig }: { config: AgentConfig; changeConfig: ChangeConfig }) {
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
    const saved = await run(() => changeConfig(() => castApi.agentUpdateConfig({ instructions })));
    if (sending.current === instructions) sending.current = null;
    if (saved) setDraft((current) => (current === instructions ? null : current));
  }

  return (
    <SettingSection title="Instructions" description="What the assistant should always know about your services.">
      <Textarea
        aria-label="Instructions"
        rows={3}
        value={draft ?? config.instructions}
        onValueChange={setDraft}
        onBlur={() => void handleBlur()}
        placeholder="For example: We use the NIV. Keep song titles in title case."
      />
      <ErrorLine>{error}</ErrorLine>
    </SettingSection>
  );
}
