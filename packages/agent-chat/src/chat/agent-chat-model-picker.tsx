import { MagnifyingGlass, SlidersHorizontal } from '@phosphor-icons/react';
import { useState } from 'react';
import type { AgentModelInfo, AgentProviderId } from '@lumacast/agent-model';
import { Button, ContextMenu, DropdownMenu, CaretDown, Check, TextField } from '@lumacast/ui';
import { ModelVendorLogo } from '../model-vendor-logo';
import { useAgentChat, useOpenAssistantSettings } from './agent-chat-context';
import { savedModel, useModelCatalogs, type ModelCatalog } from './agent-chat-model-catalog';

/** More models than fit without scrolling a long way. */
const SEARCHABLE_COUNT = 12;

/** Which model this chat runs on. Open state is lifted so a notice can open it. */
export function ModelPicker({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { state, actions, isRunning } = useAgentChat();
  const { catalogs, connections, catalogKey, baseUrlFor, loadCatalog } = useModelCatalogs();
  const openSettings = useOpenAssistantSettings('providers');
  const [query, setQuery] = useState('');
  const { provider, model } = state.model;
  const running = state.threadId ? isRunning(state.threadId) : false;
  const catalogOf = (id: AgentProviderId): ModelCatalog => catalogs[catalogKey(id)] ?? { models: [], loading: true, error: null };
  const selected = provider && model ? catalogOf(provider).models.find((entry) => entry.id === model) ?? savedModel(model) : null;
  const label = selected?.label ?? 'Choose Model';

  const groups = connections.map((connection) => {
    const { models, loading, error } = catalogOf(connection.id);
    // The assistant checks its work by looking, so a model that can't see is not offered, even when it is in use.
    const blind = new Set(models.flatMap((entry) => (entry.supportsPictures === false ? [entry.id] : [])));
    const entries = new Map(models.filter((entry) => !blind.has(entry.id)).map((entry) => [entry.id, entry]));
    const inUse = [provider === connection.id ? model : null, state.config?.provider === connection.id ? state.config.model : null];
    for (const id of inUse) if (id && !entries.has(id) && !blind.has(id)) entries.set(id, savedModel(id));
    return { connection, loading, error, onlyBlind: blind.size > 0 && entries.size === 0, models: [...entries.values()].sort(byLabel) };
  });
  const searchable = groups.reduce((total, group) => total + group.models.length, 0) > SEARCHABLE_COUNT;
  const needle = searchable ? query.trim().toLowerCase() : '';
  const shown = groups
    .map((group) => ({ ...group, models: group.models.filter((entry) => `${entry.label} ${entry.id}`.toLowerCase().includes(needle)) }))
    .filter((group) => needle === '' || group.models.length > 0);

  function handleOpenChange(next: boolean) {
    if (next) setQuery('');
    onOpenChange(next);
  }

  function select(id: AgentProviderId, entry: AgentModelInfo, isDefault: boolean) {
    // Choosing the default follows it, should it change later.
    void actions.setModel(isDefault ? { provider: null, model: null } : { provider: id, model: entry.id });
  }

  return (
    <DropdownMenu
      side="top"
      align="start"
      className="w-64"
      label="Model"
      disabled={running}
      open={open && !running}
      onOpenChange={handleOpenChange}
      trigger={(
        <Button label={`Model: ${label}`} variant="ghost" size="md" disabled={running} className="min-w-0 px-2">
          {selected ? <ModelVendorLogo vendor={selected.vendor} className="size-icon-sm" /> : null}
          <span className="max-w-48 truncate">{label}</span>
          <CaretDown className="size-icon-sm shrink-0 text-tertiary" />
        </Button>
      )}
    >
      {searchable ? (
        <DropdownMenu.Row label="Search models" className="pb-1">
          <TextField size="sm" type="search" aria-label="Search models" placeholder="Search models" value={query} onValueChange={setQuery}>
            <span className="order-first flex shrink-0 items-center text-tertiary"><MagnifyingGlass className="size-icon-md" /></span>
          </TextField>
        </DropdownMenu.Row>
      ) : null}
      {shown.map(({ connection, loading, error, onlyBlind, models }) => (
        <div key={connection.id} role="group" aria-label={connection.label}>
          <div className="px-2 pt-1.5 pb-1 text-caption text-tertiary">{connection.label}</div>
          {loading && models.length === 0 ? <div className="px-2 py-1.5 text-body-sm text-tertiary">Loading…</div> : null}
          {error ? (
            <DropdownMenu.Row label={`${connection.label} retry`} className="flex items-center gap-2">
              <span role="alert" title={error} className="flex-1 text-body-sm text-error">Couldn’t load models.</span>
              <Button size="sm" onClick={() => loadCatalog(connection.id, catalogKey(connection.id), baseUrlFor(connection.id), true)}>Retry</Button>
            </DropdownMenu.Row>
          ) : null}
          {!loading && !error && models.length === 0 ? <div className="px-2 py-1.5 text-body-sm text-tertiary">{onlyBlind ? 'No models that can look at pictures.' : 'No models available.'}</div> : null}
          {models.map((entry) => {
            const isDefault = state.config?.provider === connection.id && state.config.model === entry.id;
            return (
              <ContextMenu.Item key={entry.id} onSelect={() => select(connection.id, entry, isDefault)}>
                <ModelVendorLogo vendor={entry.vendor} className="size-icon-md" />
                <span className="min-w-0 flex-1 truncate">{entry.label}</span>
                {entry.isFree ? <span className="rounded-control bg-success-soft px-1 py-0.5 text-label-sm text-success">Free</span> : null}
                {isDefault ? <span className="text-tertiary">Default</span> : null}
                {provider === connection.id && model === entry.id ? <Check className="size-icon-sm shrink-0" /> : null}
              </ContextMenu.Item>
            );
          })}
          <DropdownMenu.Separator />
        </div>
      ))}
      {shown.length === 0 && needle !== '' ? <div className="px-2 py-1.5 text-body-sm text-tertiary">No models match.</div> : null}
      <DropdownMenu.Item label="Manage Models…" icon={<SlidersHorizontal />} onSelect={openSettings} />
    </DropdownMenu>
  );
}

function byLabel(a: AgentModelInfo, b: AgentModelInfo): number {
  return a.label.localeCompare(b.label, undefined, { sensitivity: 'base', numeric: true });
}
