import type { AgentConfig, AgentCredentialStatus, AgentProviderId } from '@lumacast/protocol';
import { Body } from '@lumacast/ui';
import { castApi } from '@renderer/runtime/cast-gateway';
import { DefaultModelPicker } from './default-model-picker';
import { PROVIDER_COPY } from './provider-copy';
import { ProviderRow } from './provider-row';
import { ErrorLine, SettingGroup, SettingRow, SettingSection, thisComputer } from './setting-parts';
import { useTask, type ChangeConfig } from './use-assistant-settings';

export function ChatSection({ config, statuses, changeConfig, onStatuses }: {
  config: AgentConfig;
  statuses: AgentCredentialStatus[];
  changeConfig: ChangeConfig;
  onStatuses: (statuses: AgentCredentialStatus[]) => void;
}) {
  const { error, run } = useTask();

  function handleSelectModel(provider: AgentProviderId, model: string) {
    void run(() => changeConfig(
      () => castApi.agentUpdateConfig({ provider, model }),
      (current) => ({ ...current, provider, model }),
    ));
  }

  return (
    <SettingSection
      title="Chat"
      description={`Connect the providers you use. If a provider’s app is already on ${thisComputer()}, LumaCast offers it first, so you can use your own plan instead of an API key.`}
    >
      <SettingGroup title="Providers">
        {PROVIDER_COPY.map((provider) => (
          <ProviderRow
            key={provider.id}
            provider={provider}
            status={statuses.find((entry) => entry.provider === provider.id)}
            config={config}
            changeConfig={changeConfig}
            onStatuses={onStatuses}
          />
        ))}
      </SettingGroup>
      <SettingGroup title="Model">
        <SettingRow
          title="Default model"
          support={<><Body.sm tone="secondary">New chats start with this one.</Body.sm><ErrorLine>{error}</ErrorLine></>}
        >
          <DefaultModelPicker config={config} statuses={statuses} onSelect={handleSelectModel} />
        </SettingRow>
      </SettingGroup>
    </SettingSection>
  );
}
