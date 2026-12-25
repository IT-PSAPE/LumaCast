import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { AGENT_PROVIDERS, agentProviderBaseUrl, type AgentConfig, type AgentCredentialStatus } from '@lumacast/agent-model';
import { Button, Field, TextField } from '@lumacast/ui';
import { useAgentApp } from '../app';
import type { ProviderCopy } from './provider-copy';
import { ErrorLine } from './setting-parts';
import { useTask, type ChangeConfig } from './use-assistant-settings';

function isWebAddress(address: string): boolean {
  try {
    return ['http:', 'https:'].includes(new URL(address).protocol);
  } catch {
    return false;
  }
}

/** Connecting with an API key, opened inside the provider's row. */
export function ProviderKeyForm({ provider, status, config, changeConfig, onStatuses, onClose }: {
  provider: ProviderCopy;
  status: AgentCredentialStatus | undefined;
  config: AgentConfig;
  changeConfig: ChangeConfig;
  onStatuses: (statuses: AgentCredentialStatus[]) => void;
  onClose: () => void;
}) {
  const { bridge } = useAgentApp();
  const savedAddress = agentProviderBaseUrl(config, provider.id) ?? '';
  const isOther = provider.id === 'openai-compatible';
  // OpenCode Zen has its own address; the field is only there to change a different one saved before.
  const [asksAddress] = useState(() => isOther
    || (provider.id === 'opencode' && savedAddress !== AGENT_PROVIDERS.find((entry) => entry.id === 'opencode')?.defaultBaseUrl));
  const [address, setAddress] = useState(savedAddress);
  const [apiKey, setApiKey] = useState('');
  const [saving, setSaving] = useState(false);
  const [addressError, setAddressError] = useState<string | null>(null);
  const [refusal, setRefusal] = useState<string | null>(null);
  const { error, run } = useTask();
  const firstField = useRef<HTMLInputElement | null>(null);

  // Opening the form is asking to type in it.
  useEffect(() => { firstField.current?.focus(); }, []);

  const key = apiKey.trim();
  const nextAddress = address.trim();
  const addressChanged = asksAddress && nextAddress !== savedAddress;
  // Main keeps a blank key for a server that doesn't check one. A stored key stays when only the address is new.
  const keyToSave = key !== '' ? key : isOther && !status?.hasKey ? ' ' : null;
  const canSave = !saving && (keyToSave !== null || addressChanged) && !(isOther && nextAddress === '');

  async function saveKey() {
    if (addressChanged) await changeConfig(() => bridge.agentUpdateConfig({ providerBaseUrls: { [provider.id]: nextAddress || null } }));
    if (keyToSave !== null) {
      const result = await bridge.agentSetCredential({ provider: provider.id, apiKey: keyToSave });
      if (!result.ok) {
        const check = isOther ? 'Check the address' : 'Check your connection';
        setRefusal(result.reason === 'rejected'
          ? `${provider.subject} didn’t accept this key. Check it and try again.`
          : `Couldn’t reach ${provider.object}. ${check} and try again.`);
        return;
      }
      const usesApp = result.statuses.some((entry) => entry.provider === provider.id && entry.connection === 'app');
      onStatuses(usesApp ? await bridge.agentUseProviderApp({ provider: provider.id, use: false }) : result.statuses);
    }
    setApiKey('');
    onClose();
  }

  async function handleSave() {
    if (!canSave) return;
    if (asksAddress && nextAddress !== '' && !isWebAddress(nextAddress)) {
      setAddressError('Enter an address that starts with http:// or https://.');
      return;
    }
    setAddressError(null);
    setRefusal(null);
    setSaving(true);
    await run(saveKey);
    setSaving(false);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'Enter') {
      event.preventDefault();
      void handleSave();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      onClose();
    }
  }

  return (
    <div className="flex flex-col gap-2 pb-2 pl-8">
      {asksAddress ? (
        <Field labelPlacement="hidden" invalid={addressError !== null}>
          <Field.Label>{`${provider.name} server address`}</Field.Label>
          <TextField
            ref={firstField}
            type="url"
            value={address}
            onValueChange={setAddress}
            onKeyDown={handleKeyDown}
            readOnly={saving}
            spellCheck={false}
            placeholder="Server address, such as http://localhost:1234/v1"
          />
          {addressError ? <Field.Error>{addressError}</Field.Error> : null}
        </Field>
      ) : null}
      <div className="flex items-center gap-2">
        <Field labelPlacement="hidden" invalid={refusal !== null} className="flex-1">
          <Field.Label>{`${provider.name} key`}</Field.Label>
          <TextField
            ref={asksAddress ? undefined : firstField}
            type="password"
            value={apiKey}
            onValueChange={setApiKey}
            onKeyDown={handleKeyDown}
            readOnly={saving}
            autoComplete="off"
            spellCheck={false}
            placeholder={provider.keyPlaceholder}
          />
        </Field>
        <Button size="md" variant="primary" loading={saving} disabled={!canSave} onClick={() => void handleSave()}>Save</Button>
        <Button size="md" variant="ghost" onClick={onClose}>Cancel</Button>
      </div>
      {refusal ?? error ? <ErrorLine>{refusal ?? error}</ErrorLine> : provider.keyPage ? (
        <a
          href={provider.keyPage.url}
          target="_blank"
          rel="noopener noreferrer"
          className="self-start rounded-control text-label-sm text-brand outline-none hover:underline focus-visible:ring-2 focus-visible:ring-focus-ring"
        >
          Get a key from {provider.keyPage.source}
        </a>
      ) : null}
    </div>
  );
}
