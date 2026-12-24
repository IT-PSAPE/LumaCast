import { Gear, MonitorArrowUp } from '@phosphor-icons/react';
import { useState, type KeyboardEvent } from 'react';
import { Button, Label, Panel, Plus, Popover, StatusDot } from '@lumacast/ui';
import { useOutputChannels, type OutputChannelEntry } from '../../contexts/output-channels';
import { useWorkbench } from '../../contexts/workbench-context';
import { ndiOutputStatusLabel } from '../../utils/ndi-output-status';
import { OutputActions, OutputName, OutputRoute, useAddOutput, useOutputRename } from './output-channel-parts';

interface OutputsPopoverProps {
  /** Outputs with no toggle beside the button; a dot on the button shows when one of them is on. */
  untoggled: readonly OutputChannelEntry[];
  onTriggerKeyDown: (event: KeyboardEvent) => void;
}

/** Status, on and off, and settings of every output, without leaving the current screen. */
export function OutputsPopover({ untoggled, onTriggerKeyDown }: OutputsPopoverProps) {
  const [open, setOpen] = useState(false);
  const on = untoggled.filter(({ status }) => status.kind !== 'off');
  const failing = on.some(({ status }) => status.kind === 'unavailable');
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <span className="relative inline-flex">
        <Popover.Trigger
          render={<Button.Icon size="md" label="Outputs" title={['Outputs', ...on.map(({ channel, status }) => ndiOutputStatusLabel(channel.name, status))].join(' · ')} onKeyDown={onTriggerKeyDown}><MonitorArrowUp /></Button.Icon>}
        />
        {on.length > 0 ? <StatusDot tone={failing ? 'warning' : 'success'} className="pointer-events-none absolute -top-px -right-px" /> : null}
      </span>
      <Popover.Content placement="bottom-end" className="max-h-(--available-height) w-100 max-w-(--available-width) p-0">
        <OutputsPanel onClose={() => setOpen(false)} />
      </Popover.Content>
    </Popover.Root>
  );
}

function OutputsPanel({ onClose }: { onClose: () => void }) {
  const entries = useOutputChannels();
  const { addedId, addOutput, isFull } = useAddOutput();
  const { actions: { setSettingsTab, setWorkbenchMode } } = useWorkbench();

  function handleOpenSettings() {
    setSettingsTab('output');
    setWorkbenchMode('settings');
    onClose();
  }

  return (
    <section aria-labelledby="outputs-popover-title">
      <Panel.Header divided={false}>
        <h2 id="outputs-popover-title" className="flex min-w-0 flex-1"><Label.md tone="primary" weight="strong">Outputs</Label.md></h2>
        <Panel.HeaderActions>
          <Button.Icon label="Add output" disabled={isFull} onClick={addOutput}><Plus /></Button.Icon>
          <Button.Icon variant="ghost" label="Open Settings" onClick={handleOpenSettings}><Gear /></Button.Icon>
        </Panel.HeaderActions>
      </Panel.Header>
      <div className="divide-y divide-secondary border-t border-secondary">
        {entries.map((entry) => <OutputRow key={entry.channel.id} {...entry} isNew={entry.channel.id === addedId} />)}
      </div>
    </section>
  );
}

function OutputRow({ channel, status, isNew }: OutputChannelEntry & { isNew: boolean }) {
  const { renameRef, startRename } = useOutputRename(isNew);
  return (
    <div role="group" aria-label={channel.name} className="flex flex-col gap-2 px-3 pt-2 pb-3" data-output={channel.id} data-output-status={status.kind}>
      <div className="flex min-w-0 items-center gap-2">
        <h3 className="flex min-w-0 flex-1"><OutputName channel={channel} status={status} renameRef={renameRef} /></h3>
        <OutputActions channel={channel} status={status} onRename={startRename} />
      </div>
      <OutputRoute channel={channel} size="sm" />
    </div>
  );
}
