import { CaretDown, Check } from '@phosphor-icons/react';
import { useEffect, useRef } from 'react';
import type { AgentModelInfo } from '@lumacast/protocol';
import { Button, ContextMenu, DropdownMenu } from '@lumacast/ui';
import { ModelVendorLogo } from '@renderer/features/agent/model-vendor-logo';
import { useAgentChat } from './agent-chat-context';
import { savedModel, useModelCatalogs } from './agent-chat-model-catalog';

export function ModelPicker() {
  const { state, actions, isRunning } = useAgentChat();
  const { catalogs, connections, catalogKey, baseUrlFor, loadCatalog } = useModelCatalogs();
  const thread = state.activeThread;
  const provider = thread?.provider ?? state.config?.provider ?? null;
  const model = thread?.model ?? state.config?.model ?? null;
  const isOverride = thread ? thread.provider != null || thread.model != null : false;
  const running = thread ? isRunning(thread.id) : false;
  const selectedModel = provider && model ? catalogs[catalogKey(provider)]?.models.find((entry) => entry.id === model) ?? savedModel(model) : null;
  const label = selectedModel?.label ?? 'Model';
  const triggerRef = useRef<HTMLButtonElement>(null);
  const invalid = state.modelValidation === 'not-found';
  useEffect(() => {
    if (invalid) triggerRef.current?.focus();
  }, [invalid]);

  if (!thread) {
    const error = provider ? catalogs[catalogKey(provider)]?.error : null;
    return <div className="flex items-center gap-2 self-start px-2 py-1 text-xs text-tertiary"><ModelVendorLogo vendor={selectedModel?.vendor ?? null} className="size-3.5" /><span>{label}</span>{error && provider ? <><span role="alert" title={error} className="text-error">Couldn’t load models.</span><Button variant="ghost" onClick={() => loadCatalog(provider, catalogKey(provider), baseUrlFor(provider), true)}>Retry</Button></> : null}</div>;
  }

  return (
    <DropdownMenu
      side="top"
      align="start"
      matchTriggerWidth
      className="max-h-64 min-w-48"
      trigger={(
        <Button ref={triggerRef} label="Model" variant="ghost" size="xs" shape="pill" disabled={running} className="self-start">
          <ModelVendorLogo vendor={selectedModel?.vendor ?? null} className="size-3.5" />
          <span className="max-w-40 truncate">{label}</span>
          {selectedModel?.isFree ? <span className="rounded-control bg-success-soft px-1 py-0.5 text-annotation font-medium text-success">Free</span> : null}
          <CaretDown className="size-icon-xs shrink-0 text-tertiary" />
        </Button>
      )}
    >
      <ContextMenu.Item disabled={running} onSelect={() => void actions.setThreadModel(thread.id, null, null)}>
        <span className="flex-1">Default</span>
        {!isOverride ? <Check className="size-icon-sm" /> : null}
      </ContextMenu.Item>
      <DropdownMenu.Separator />
      {connections.map((connection) => (
        <ProviderModelGroup
          key={catalogKey(connection.id)}
          label={connection.label}
          models={catalogs[catalogKey(connection.id)]?.models ?? []}
          loading={catalogs[catalogKey(connection.id)]?.loading ?? true}
          error={catalogs[catalogKey(connection.id)]?.error ?? null}
          onRetry={() => loadCatalog(connection.id, catalogKey(connection.id), baseUrlFor(connection.id), true)}
          shortlist={state.config?.composerModels?.[connection.id] ?? []}
          activeModel={provider === connection.id ? model : null}
          isOverride={isOverride}
          disabled={running}
          onSelect={(id) => void actions.setThreadModel(thread.id, connection.id, id)}
        />
      ))}
    </DropdownMenu>
  );
}

function ProviderModelGroup({ label, models, loading, error, onRetry, shortlist, activeModel, isOverride, disabled, onSelect }: {
  label: string; models: AgentModelInfo[]; loading: boolean; error: string | null; onRetry: () => void;
  shortlist: string[]; activeModel: string | null; isOverride: boolean; disabled: boolean; onSelect: (model: string) => void;
}) {
  const entries = new Map(models.map((entry) => [entry.id, entry]));
  for (const id of [...shortlist, ...(activeModel ? [activeModel] : [])]) {
    if (!entries.has(id)) entries.set(id, savedModel(id));
  }
  const visible = [...entries.values()].filter((entry) => shortlist.length === 0 || shortlist.includes(entry.id) || entry.id === activeModel)
    .sort((a, b) => a.label.localeCompare(b.label, undefined, { sensitivity: 'base', numeric: true }));
  return (
    <div role="group" aria-label={label}>
      <div className="px-2 pt-2 pb-1 text-xs font-medium text-tertiary">{label}</div>
      {loading ? <div className="px-2 py-1 text-xs text-tertiary">Loading…</div> : null}
      {error ? <DropdownMenu.Row label={`${label} retry`} className="flex items-center gap-2"><span role="alert" title={error} className="flex-1 text-xs text-error">Couldn’t load models.</span><Button variant="ghost" onClick={onRetry}>Retry</Button></DropdownMenu.Row> : null}
      {!loading && !error && visible.length === 0 ? <div className="px-2 py-1 text-xs text-tertiary">No models available.</div> : null}
      {visible.map((entry) => (
        <ContextMenu.Item key={entry.id} disabled={disabled} onSelect={() => onSelect(entry.id)}>
          <ModelVendorLogo vendor={entry.vendor} className="size-3.5" />
          <span className="flex-1 truncate">{entry.label}</span>
          {entry.isFree ? <span className="rounded-control bg-success-soft px-1 py-0.5 text-annotation font-medium text-success">Free</span> : null}
          {isOverride && activeModel === entry.id ? <Check className="size-icon-sm" /> : null}
        </ContextMenu.Item>
      ))}
    </div>
  );
}
