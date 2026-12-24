import { Button, Panel, Plus } from '@lumacast/ui';
import { useOutputChannels, type OutputChannelEntry } from '../../contexts/output-channels';
import { OutputActions, OutputName, OutputRoute, useAddOutput, useOutputRename } from './output-channel-parts';

export function OutputSettingsPanel() {
  const entries = useOutputChannels();
  const { addedId, addOutput, isFull } = useAddOutput();
  return (
    <section aria-labelledby="output-settings-title" className="flex flex-col gap-3">
      <header className="flex items-center justify-between gap-3">
        <h2 id="output-settings-title" className="text-label-sm font-semibold text-primary">Outputs</h2>
        <Button size="sm" onClick={addOutput} disabled={isFull}><Plus className="size-icon-md" />Add output</Button>
      </header>
      {entries.map((entry) => <OutputCard key={entry.channel.id} {...entry} isNew={entry.channel.id === addedId} />)}
    </section>
  );
}

function OutputCard({ channel, status, isNew }: OutputChannelEntry & { isNew: boolean }) {
  const { renameRef, startRename } = useOutputRename(isNew);
  return (
    <Panel role="group" aria-label={channel.name} variant="raised" fill={false} data-output={channel.id} data-output-status={status.kind}>
      <Panel.Header>
        <Panel.HeaderContent className="flex-1"><OutputName channel={channel} status={status} renameRef={renameRef} /></Panel.HeaderContent>
        <Panel.HeaderActions><OutputActions channel={channel} status={status} onRename={startRename} /></Panel.HeaderActions>
      </Panel.Header>
      <Panel.Body padded><OutputRoute channel={channel} /></Panel.Body>
    </Panel>
  );
}
