import { memo, useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { inferModelVendor, prettifyModelId, type AgentConfig, type AgentCredentialStatus, type AgentModelInfo, type AgentProviderId } from '@lumacast/protocol';
import { Body, Button, CaretDown, Label, ListRow, Popover, TextField } from '@lumacast/ui';
import { MagnifyingGlass } from '@phosphor-icons/react';
import { ModelVendorLogo } from '@renderer/features/agent';
import { useModelCatalogs } from './use-model-catalogs';

type SelectModel = (provider: AgentProviderId, model: string) => void;

const ModelOption = memo(function ModelOption({ id, index, provider, model, selected, highlighted, onSelect, onHighlight }: {
  id: string;
  index: number;
  provider: AgentProviderId;
  model: AgentModelInfo;
  selected: boolean;
  highlighted: boolean;
  onSelect: SelectModel;
  onHighlight: (index: number) => void;
}) {
  return (
    <ListRow
      as="button"
      density="compact"
      selected={highlighted}
      title={model.id}
      onClick={() => onSelect(provider, model.id)}
      surfaceProps={{
        role: 'option',
        id,
        tabIndex: -1,
        'aria-selected': selected,
        'aria-current': undefined,
        onMouseMove: () => onHighlight(index),
      }}
    >
      <ListRow.Leading><ModelVendorLogo vendor={model.vendor} className="size-icon-md" /></ListRow.Leading>
      <ListRow.Content><Label.md className={selected ? 'text-brand' : undefined}>{model.label}</Label.md></ListRow.Content>
    </ListRow>
  );
});

/** Every connected provider's models in one list. Providers such as OpenRouter return hundreds, so it is searched by typing. */
export function DefaultModelPicker({ config, statuses, onSelect }: { config: AgentConfig; statuses: AgentCredentialStatus[]; onSelect: SelectModel }) {
  const { catalogs, retry } = useModelCatalogs(config, statuses);
  const listId = useId();
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState('');
  const [highlighted, setHighlighted] = useState(0);

  const { groups, options } = useMemo(() => {
    const query = filter.trim().toLowerCase();
    const flat: { provider: AgentProviderId; model: AgentModelInfo }[] = [];
    const shown = catalogs.map((catalog) => {
      const start = flat.length;
      const models = query === '' ? catalog.models : catalog.models.filter((model) => `${model.label} ${model.id}`.toLowerCase().includes(query));
      for (const model of models) flat.push({ provider: catalog.provider, model });
      return { ...catalog, models, start };
    });
    return { groups: shown.filter((group) => group.models.length > 0 || group.state !== 'ready'), options: flat };
  }, [catalogs, filter]);

  const current = config.provider && config.model ? { provider: config.provider, id: config.model } : null;
  const currentModel = current && catalogs.find((catalog) => catalog.provider === current.provider)?.models.find((model) => model.id === current.id);
  const currentLabel = current ? currentModel?.label ?? prettifyModelId(current.id) : 'Choose a model';
  const optionId = (index: number) => `${listId}-option-${index}`;

  useEffect(() => {
    if (open) listRef.current?.querySelector(`[id="${listId}-option-${highlighted}"]`)?.scrollIntoView?.({ block: 'nearest' });
  }, [open, listId, highlighted]);

  function handleOpen() {
    setFilter('');
    const index = current ? catalogs.flatMap((catalog) => catalog.models.map((model) => ({ provider: catalog.provider, id: model.id })))
      .findIndex((option) => option.provider === current.provider && option.id === current.id) : 0;
    setHighlighted(Math.max(0, index));
    setOpen(true);
    // Focus the search field on next paint, after the popover mounts.
    requestAnimationFrame(() => inputRef.current?.focus());
  }

  function handleClose() {
    setOpen(false);
    triggerRef.current?.focus();
  }

  const handleSelect = useRef<SelectModel>(() => undefined);
  handleSelect.current = (provider, model) => {
    handleClose();
    if (provider !== current?.provider || model !== current.id) onSelect(provider, model);
  };
  // Stable, so moving through a long list redraws two rows rather than all of them.
  const selectOption = useCallback<SelectModel>((provider, model) => handleSelect.current(provider, model), []);

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setHighlighted((index) => Math.min(index + 1, Math.max(0, options.length - 1)));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setHighlighted((index) => Math.max(index - 1, 0));
    } else if (event.key === 'Enter') {
      event.preventDefault();
      const option = options[highlighted];
      if (option) selectOption(option.provider, option.model.id);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      handleClose();
    }
  }

  return (
    <>
      <Button
        ref={triggerRef}
        onClick={open ? handleClose : handleOpen}
        disabled={catalogs.length === 0}
        label={`Default model: ${currentLabel}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        className="w-width-sm"
      >
        {current ? <ModelVendorLogo vendor={currentModel ? currentModel.vendor : inferModelVendor(current.id)} className="size-icon-md" /> : null}
        <span className="min-w-0 flex-1 truncate text-left">{currentLabel}</span>
        <CaretDown className="size-icon-sm shrink-0 text-tertiary" />
      </Button>
      <Popover.Root anchor={triggerRef.current} open={open} onOpenChange={(next) => { if (next) handleOpen(); else setOpen(false); }}>
        <Popover.Content placement="bottom-end" axisLock className="w-width-md max-w-none overflow-hidden p-0">
          <div className="p-1">
            <TextField
              ref={inputRef}
              size="sm"
              aria-label="Search models"
              value={filter}
              onValueChange={(next) => { setFilter(next); setHighlighted(0); }}
              onKeyDown={handleKeyDown}
              placeholder="Search models"
              inputProps={{
                role: 'combobox',
                'aria-expanded': open,
                'aria-controls': listId,
                'aria-activedescendant': options[highlighted] ? optionId(highlighted) : undefined,
                'aria-autocomplete': 'list',
                'data-shortcuts-scope': 'ignore',
              }}
            >
              <span className="order-first flex shrink-0 items-center text-tertiary"><MagnifyingGlass className="size-icon-md" /></span>
            </TextField>
          </div>
          <div ref={listRef} id={listId} role="listbox" aria-label="Models" className="max-h-72 overflow-y-auto p-1">
            {groups.map((group) => (
              <div key={group.provider} role="group" aria-label={group.name}>
                <Label.sm tone="muted" className="px-1.5 pt-2 pb-1">{group.name}</Label.sm>
                {group.state === 'loading' ? <Body.sm tone="muted" className="px-1.5 py-1">Loading…</Body.sm> : null}
                {group.state === 'failed' ? (
                  <div className="flex items-center justify-between gap-2 px-1.5 py-1">
                    <Body.sm tone="muted">Couldn’t load these models.</Body.sm>
                    <Button size="sm" label={`Retry ${group.name}`} onClick={() => retry(group.provider)}>Retry</Button>
                  </div>
                ) : null}
                {group.models.map((model, offset) => (
                  <ModelOption
                    key={model.id}
                    id={optionId(group.start + offset)}
                    index={group.start + offset}
                    provider={group.provider}
                    model={model}
                    selected={current?.provider === group.provider && current.id === model.id}
                    highlighted={group.start + offset === highlighted}
                    onSelect={selectOption}
                    onHighlight={setHighlighted}
                  />
                ))}
              </div>
            ))}
            {groups.length === 0 ? <Body.sm tone="muted" className="px-1.5 py-1">{filter ? 'No models match.' : 'No models available.'}</Body.sm> : null}
          </div>
        </Popover.Content>
      </Popover.Root>
    </>
  );
}
