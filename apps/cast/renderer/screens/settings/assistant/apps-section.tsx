import { useEffect, useRef, useState } from 'react';
import type { AgentMcpInstructionFormat, AgentMcpStatus, AgentProviderId } from '@lumacast/protocol';
import { Body, Button, Check, Switch, useConfirm } from '@lumacast/ui';
import { Copy } from '@phosphor-icons/react';
import { ProviderLogo } from '@renderer/features/agent';
import { castApi } from '@renderer/runtime/cast-gateway';
import { ErrorLine, SettingGroup, SettingRow, SettingSection, thisComputer } from './setting-parts';
import { saveInOrder, useTask } from './use-assistant-settings';

const COPIED_MS = 2000;

/** The mark of the company behind an app that connected, going by the name it gave. */
function appProvider(name: string): AgentProviderId {
  if (/claude/i.test(name)) return 'anthropic';
  if (/codex|chatgpt|openai/i.test(name)) return 'openai';
  if (/gemini/i.test(name)) return 'google';
  if (/opencode/i.test(name)) return 'opencode';
  return 'openai-compatible';
}

function lastUsed(iso: string): string {
  const day = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const then = new Date(iso);
  const now = new Date();
  const days = Math.max(0, Math.round((day(now) - day(then)) / 86_400_000));
  if (days < 7) return `Last used ${new Intl.RelativeTimeFormat('en', { numeric: 'auto' }).format(-days, 'day')}`;
  const year = then.getFullYear() === now.getFullYear() ? undefined : 'numeric';
  return `Last used ${then.toLocaleDateString('en', { day: 'numeric', month: 'long', year })}`;
}

export function AppsSection({ status, onStatus }: { status: AgentMcpStatus; onStatus: (status: AgentMcpStatus) => void }) {
  const confirm = useConfirm();
  const { error, run } = useTask();
  // The switch follows the latest click while main is still starting or stopping the server.
  const [wanted, setWanted] = useState<boolean | null>(null);
  const clicks = useRef(0);
  const [copied, setCopied] = useState<AgentMcpInstructionFormat | null>(null);
  const enabled = wanted ?? status.enabled;

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(null), COPIED_MS);
    return () => window.clearTimeout(timer);
  }, [copied]);

  async function handleToggle(next: boolean) {
    const click = clicks.current + 1;
    clicks.current = click;
    setWanted(next);
    await run(async () => { onStatus(await saveInOrder(() => castApi.agentSetMcpEnabled({ enabled: next }))); });
    if (clicks.current === click) setWanted(null);
  }

  function handleCopy(format: AgentMcpInstructionFormat) {
    void run(async () => {
      await castApi.agentCopyMcpInstruction({ format });
      setCopied(format);
    });
  }

  function handleResetKey() {
    void confirm({
      title: 'Reset the key?',
      description: 'Every app is disconnected. Copy the instruction again to reconnect.',
      confirmLabel: 'Reset Key',
      tone: 'danger',
      onConfirm: async () => { onStatus(await castApi.agentResetMcpKey()); },
    });
  }

  return (
    <SettingSection
      title={`Apps on ${thisComputer()}`}
      description="Let AI apps like Claude Code or Codex control LumaCast. They follow your rules under Permissions and ask you in their own window when an action needs your OK."
    >
      <SettingRow
        title={`Allow apps on ${thisComputer()}`}
        support={<>
          <Body.sm tone="secondary">Off until you turn it on. Only apps on {thisComputer()} can connect.</Body.sm>
          <ErrorLine>{error ?? status.lastError}</ErrorLine>
        </>}
      >
        <Switch aria-label={`Allow apps on ${thisComputer()}`} checked={enabled} onCheckedChange={(next) => void handleToggle(next)} />
      </SettingRow>
      {enabled ? (
        <>
          <SettingGroup title="Connect an app">
            <div className="flex flex-col gap-2">
              <Body.sm tone="secondary">Paste this into the app you want to connect. It sets itself up.</Body.sm>
              {/* Main copies the real key; it is never sent here, so the text shows a gap in its place. */}
              <Body.sm tone="primary" className="rounded-control border border-secondary bg-secondary py-2 pr-2 pl-3 wrap-anywhere">
                {`Add LumaCast as an MCP server. It runs at ${status.endpoint} and every request needs the header Authorization: Bearer ….`}
              </Body.sm>
              <Button size="md" className="self-start" onClick={() => handleCopy('instruction')}>
                {copied === 'instruction' ? 'Copied' : 'Copy Instruction'}
              </Button>
              <Body.sm tone="secondary">Or run this in Terminal for Claude Code:</Body.sm>
              <div className="flex items-center gap-2 rounded-control border border-secondary bg-secondary py-2 pr-2 pl-3">
                <Body.sm tone="primary" className="flex-1 wrap-anywhere">
                  {`claude mcp add --transport http lumacast ${status.endpoint} --header "Authorization: Bearer …"`}
                </Body.sm>
                <Button.Icon size="sm" label={copied === 'claude-code' ? 'Copied' : 'Copy Command'} onClick={() => handleCopy('claude-code')}>
                  {copied === 'claude-code' ? <Check /> : <Copy />}
                </Button.Icon>
              </div>
            </div>
          </SettingGroup>
          <div className="flex flex-col">
            {status.apps.length > 0 ? (
              <SettingGroup title="Connected">
                {status.apps.map((app) => (
                  <SettingRow
                    key={app.name}
                    leading={<ProviderLogo provider={appProvider(app.name)} />}
                    title={app.name}
                    support={<Body.sm tone="secondary">{app.connected ? 'Connected now' : lastUsed(app.lastUsedAt)}</Body.sm>}
                  />
                ))}
              </SettingGroup>
            ) : null}
            <SettingRow title="Key" support={<Body.sm tone="secondary">Resetting it disconnects every app. Copy the instruction again to reconnect.</Body.sm>}>
              <Button size="md" onClick={handleResetKey}>Reset Key…</Button>
            </SettingRow>
          </div>
        </>
      ) : null}
    </SettingSection>
  );
}
