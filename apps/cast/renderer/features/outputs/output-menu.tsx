import { useRef, useState, type FormEvent } from 'react';
import { Button, DotsThree, DropdownMenu, Modal, TextField, useConfirm, type MenuEntry } from '@lumacast/ui';
import { NDI_DEFAULT_FRAME_RATE, NDI_FRAME_RATES, type NdiOutputName } from '@lumacast/protocol';
import { useNdi } from '../../contexts/app-context';
import { OUTPUT_LAYERS, isRequiredChannel, useOutputChannelActions, usesNativeNdi, type OutputChannelEntry, type OutputLayer } from '../../contexts/output-channels';

export const LAYER_LABELS: Record<OutputLayer, string> = { video: 'Video', media: 'Media', slide: 'Slide', overlays: 'Overlays' };

/** The settings of an output that rarely change. A tick applies at once and leaves the menu open. */
export function OutputMenu({ channel, status, onRename }: OutputChannelEntry & { onRename: () => void }) {
  const { update, remove } = useOutputChannelActions();
  const { state: { outputConfigs }, actions: { updateOutputConfig } } = useNdi();
  const confirm = useConfirm();
  const [isNamingNdi, setIsNamingNdi] = useState(false);
  const { id, name, input, hiddenLayers, destination, autoStart } = channel;
  const sender = destination.kind === 'ndi' ? destination.sender : null;

  async function handleRemove() {
    // Removing an output that is on stops it.
    if (status.kind !== 'off' && !await confirm({ title: `Remove “${name}”?`, description: 'It is on. Removing it stops it now.', confirmLabel: 'Remove', tone: 'danger' })) return;
    remove(id);
  }

  const entries: MenuEntry[] = [{ id: 'rename', label: 'Rename', onSelect: onRename }];
  if (input === 'show-program') {
    entries.push({
      id: 'shows',
      label: 'Shows',
      children: OUTPUT_LAYERS.map((layer) => {
        const shown = !hiddenLayers.includes(layer);
        return {
          id: layer, label: LAYER_LABELS[layer], checked: shown, closeOnSelect: false,
          onSelect: () => update(id, { hiddenLayers: shown ? [...hiddenLayers, layer] : hiddenLayers.filter((hidden) => hidden !== layer) }),
        };
      }),
    });
  }
  if (sender) entries.push({ id: 'ndi-name', label: 'NDI name…', onSelect: () => setIsNamingNdi(true) });
  entries.push(
    { separator: true },
    { id: 'auto-start', label: 'Turn on when LumaCast opens', checked: autoStart, closeOnSelect: false, onSelect: () => update(id, { autoStart: !autoStart }) },
  );
  if (usesNativeNdi(channel)) {
    const { withAlpha, frameRate = NDI_DEFAULT_FRAME_RATE } = outputConfigs[channel.destination.sender];
    entries.push({
      id: 'frame-rate', label: 'Frame rate',
      children: NDI_FRAME_RATES.map((rate) => ({
        id: String(rate), label: `${rate} fps`, checked: rate === frameRate,
        onSelect: () => { if (rate !== frameRate) updateOutputConfig(channel.destination.sender, { frameRate: rate }); },
      })),
    });
    entries.push({
      id: 'alpha', label: 'Transparent background', checked: withAlpha, closeOnSelect: false,
      onSelect: () => updateOutputConfig(channel.destination.sender, { withAlpha: !withAlpha }),
    });
  }
  if (!isRequiredChannel(id)) entries.push({ separator: true }, { id: 'remove', label: 'Remove', danger: true, onSelect: () => void handleRemove() });

  return (
    <>
      <DropdownMenu align="end" entries={entries} trigger={<Button.Icon variant="ghost" size="md" label={`More for ${name}`}><DotsThree /></Button.Icon>} />
      {sender && isNamingNdi ? <NdiNameDialog sender={sender} onClose={() => setIsNamingNdi(false)} /> : null}
    </>
  );
}

/** The name other devices on the network see, which can differ from the output's own. */
function NdiNameDialog({ sender, onClose }: { sender: NdiOutputName; onClose: () => void }) {
  const { state: { outputConfigs }, actions: { updateOutputConfig } } = useNdi();
  const saved = outputConfigs[sender].senderName;
  const [draft, setDraft] = useState(saved);
  const fieldRef = useRef<HTMLInputElement>(null);
  const next = draft.trim();

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (!next) return;
    if (next !== saved) updateOutputConfig(sender, { senderName: next });
    onClose();
  }

  return (
    <Modal open onClose={onClose} size="sm" initialFocus={fieldRef}>
      <Modal.Header><Modal.Title>NDI name</Modal.Title></Modal.Header>
      <form onSubmit={handleSubmit}>
        <Modal.Body className="px-4 py-3"><TextField aria-label="NDI name" value={draft} onValueChange={setDraft} ref={fieldRef} selectOnFocus /></Modal.Body>
        <Modal.Footer>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" disabled={!next}>Save</Button>
        </Modal.Footer>
      </form>
    </Modal>
  );
}
