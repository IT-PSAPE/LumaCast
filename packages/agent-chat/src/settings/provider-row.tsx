import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { AgentConfig, AgentCredentialStatus, AgentProviderApp } from '@lumacast/agent-model';
import { Body, Button, DotsThree, DropdownMenu } from '@lumacast/ui';
import { TerminalWindow } from '@phosphor-icons/react';
import { useAgentApp, useThisComputer } from '../app';
import { ProviderLogo } from '../provider-logo';
import { PLAN_NAMES, type ProviderCopy } from './provider-copy';
import { ProviderKeyForm } from './provider-key-form';
import { ErrorLine, SettingRow } from './setting-parts';
import { useTask, type ChangeConfig } from './use-assistant-settings';

function AppLine({ children }: { children: string }) {
  return (
    <div className="flex items-center gap-1 text-secondary">
      <TerminalWindow aria-hidden="true" className="size-icon-sm shrink-0" />
      <Body.sm tone="secondary">{children}</Body.sm>
    </div>
  );
}

function appSentence(provider: ProviderCopy, app: AgentProviderApp, inUse: boolean, thisComputer: string): string {
  const plan = PLAN_NAMES[provider.id];
  if (inUse) return `Using ${app.name} on ${thisComputer}. Runs on your ${plan ? `${plan} ` : ''}plan.`;
  const found = `${app.name} is on ${thisComputer}.`;
  if (app.signedIn) return `${found} Use it with your own plan.`;
  return `${found} Sign in once to use your ${plan ? `${plan} ` : ''}plan instead of a key.`;
}

function keySentence(hint: string | null): string {
  // Unknown until the key is next used, and blank for a server that needs none.
  if (hint === null) return 'Connected with a key';
  return hint.trim() === '' ? 'Connected without a key' : `Key ends in ${hint}`;
}

export function ProviderRow({ provider, status, config, changeConfig, onStatuses }: {
  provider: ProviderCopy;
  status: AgentCredentialStatus | undefined;
  config: AgentConfig;
  changeConfig: ChangeConfig;
  onStatuses: (statuses: AgentCredentialStatus[]) => void;
}) {
  const { bridge } = useAgentApp();
  const thisComputer = useThisComputer();
  const row = useRef<HTMLDivElement | null>(null);
  const wasEditing = useRef(false);
  // The sign-in this row is waiting for; cancelling, or starting another, changes the number.
  const signIn = useRef(0);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState<'app' | 'sign-in' | null>(null);
  const { error, run } = useTask();

  const app = status?.app ?? null;
  const connection = status?.connection ?? null;
  const rejected = connection !== 'app' && Boolean(status?.keyRejected);

  // The form replaces the row's buttons, so closing it hands focus back to them.
  useEffect(() => {
    if (wasEditing.current && !editing) row.current?.querySelector('button')?.focus();
    wasEditing.current = editing;
  }, [editing]);

  async function connectApp(use: boolean) {
    setBusy('app');
    await run(async () => { onStatuses(await bridge.agentUseProviderApp({ provider: provider.id, use })); });
    setBusy(null);
  }

  async function handleSignIn() {
    const attempt = signIn.current + 1;
    signIn.current = attempt;
    setBusy('sign-in');
    await run(async () => {
      try {
        // A finished sign-in also connects the app.
        onStatuses(await bridge.agentSignInProviderApp({ provider: provider.id }));
      } catch (failure) {
        // Someone who cancelled doesn't need to hear that it stopped.
        if (signIn.current === attempt) throw failure;
      }
    });
    if (signIn.current === attempt) setBusy(null);
  }

  function cancelSignIn() {
    signIn.current += 1;
    setBusy(null);
  }

  function handleUseKey() {
    cancelSignIn();
    if (connection === 'app' && status?.hasKey) void connectApp(false);
    else setEditing(true);
  }

  async function handleRemove() {
    await run(async () => {
      if (connection === 'app') onStatuses(await bridge.agentUseProviderApp({ provider: provider.id, use: false }));
      if (status?.hasKey) onStatuses(await bridge.agentDeleteCredential({ provider: provider.id }));
    });
  }

  if (editing) {
    return (
      <div ref={row} role="group" aria-label={provider.name}>
        <SettingRow leading={<ProviderLogo provider={provider.id} />} title={provider.name} />
        <ProviderKeyForm
          provider={provider}
          status={status}
          config={config}
          changeConfig={changeConfig}
          onStatuses={onStatuses}
          onClose={() => setEditing(false)}
        />
      </div>
    );
  }

  const useAppItem = app && connection !== 'app'
    ? app.signedIn
      ? <DropdownMenu.Item label={`Use ${app.name}`} onSelect={() => void connectApp(true)} />
      : <DropdownMenu.Item label={`Sign In to ${app.name}…`} onSelect={() => void handleSignIn()} />
    : null;

  let support: ReactNode = provider.description ? <Body.sm tone="secondary">{provider.description}</Body.sm> : null;
  let button: ReactNode = <Button size="md" label={`Connect ${provider.name}`} onClick={() => setEditing(true)}>Connect</Button>;
  let menu: ReactNode = null;
  if (rejected) {
    support = <Body.sm tone="secondary">{`${provider.subject} stopped accepting this key.`}</Body.sm>;
    button = <Button size="md" label={`Reconnect ${provider.name}`} onClick={() => setEditing(true)}>Reconnect</Button>;
    menu = <>{useAppItem}<DropdownMenu.Item label="Remove" onSelect={() => void handleRemove()} /></>;
  } else if (connection === 'app' && app) {
    support = <AppLine>{appSentence(provider, app, true, thisComputer)}</AppLine>;
    button = null;
    menu = (
      <>
        <DropdownMenu.Item label="Use an API Key Instead" onSelect={handleUseKey} />
        <DropdownMenu.Item label="Remove" onSelect={() => void handleRemove()} />
      </>
    );
  } else if (connection === 'key') {
    support = <Body.sm tone="secondary">{keySentence(status?.keyHint ?? null)}</Body.sm>;
    button = null;
    menu = (
      <>
        {useAppItem}
        <DropdownMenu.Item label={provider.id === 'openai-compatible' ? 'Change Server or Key' : 'Change Key'} onSelect={() => setEditing(true)} />
        <DropdownMenu.Item label="Remove" onSelect={() => void handleRemove()} />
      </>
    );
  } else if (app) {
    support = <AppLine>{appSentence(provider, app, false, thisComputer)}</AppLine>;
    button = app.signedIn
      ? <Button size="md" loading={busy === 'app'} onClick={() => void connectApp(true)}>Use {app.name}</Button>
      : <Button size="md" label={`Sign In to ${app.name}`} onClick={() => void handleSignIn()}>Sign In…</Button>;
    menu = <DropdownMenu.Item label="Use an API Key Instead" onSelect={handleUseKey} />;
  }
  // Finishing happens in the app's own window or the browser, which may never report back.
  if (busy === 'sign-in' && app) {
    button = (
      <>
        <Button size="md" loading label={`Signing in to ${app.name}`}>Sign In…</Button>
        <Button size="md" variant="ghost" onClick={cancelSignIn}>Cancel</Button>
      </>
    );
  }

  return (
    <div ref={row} role="group" aria-label={provider.name}>
      <SettingRow
        leading={<ProviderLogo provider={provider.id} />}
        title={provider.name}
        support={<>{support}<ErrorLine>{error}</ErrorLine></>}
      >
        {button}
        {menu ? (
          <DropdownMenu align="end" trigger={<Button.Icon size="sm" label={`More for ${provider.name}`}><DotsThree /></Button.Icon>}>
            {menu}
          </DropdownMenu>
        ) : null}
      </SettingRow>
    </div>
  );
}
