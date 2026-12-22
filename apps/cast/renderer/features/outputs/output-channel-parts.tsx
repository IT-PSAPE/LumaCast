import { Info, Stack, Warning } from '@phosphor-icons/react';
import { useEffect, useRef, useState, type ReactNode, type Ref } from 'react';
import { ArrowRight, Badge, Button, Select, Switch, Tooltip } from '@lumacast/ui';
import { RenameField, type RenameFieldHandle } from '../../components/form/rename-field';
import {
  MAX_OUTPUT_CHANNELS, OUTPUT_LAYERS, destinationsFor, ndiSenderFor, resolveDisplay, useOutputChannelActions, useOutputChannels, useOutputChannelsStore,
  type OutputChannel, type OutputChannelEntry, type OutputInput, type OutputLayer,
} from '../../contexts/output-channels';
import { ndiOutputTone } from '../../utils/ndi-output-status';
import { LAYER_LABELS, OutputMenu } from './output-menu';

// One output, in the parts its Settings card and its toolbar panel row share.

const SHOW_INPUTS: ReadonlyArray<{ value: OutputInput; label: string }> = [
  { value: 'show-program', label: 'Show – Program' },
  { value: 'show-preview', label: 'Show – Preview' },
  { value: 'show-stage', label: 'Show – Stage' },
];
const STREAM_INPUTS: ReadonlyArray<{ value: OutputInput; label: string }> = [
  { value: 'stream-program', label: 'Stream – Program' },
  { value: 'stream-preview', label: 'Stream – Preview' },
];
const STATUS_LABELS = { ready: 'Ready', live: 'Live', unavailable: 'Unavailable' } as const;
const LIST = new Intl.ListFormat('en-GB', { type: 'conjunction' });

/** Adds outputs, and says which one was just added so its name can open for typing. */
export function useAddOutput() {
  const { add } = useOutputChannelActions();
  const count = useOutputChannels().length;
  const [addedId, setAddedId] = useState<string | null>(null);
  return { addedId, isFull: count >= MAX_OUTPUT_CHANNELS, addOutput: () => setAddedId(add()) };
}

/** Opens an output's name for typing: at once for one that was just added, otherwise from its More menu. */
export function useOutputRename(isNew: boolean) {
  const renameRef = useRef<RenameFieldHandle>(null);
  useEffect(() => { if (isNew) renameRef.current?.startEditing(); }, [isNew]);
  return { renameRef, startRename: () => renameRef.current?.startEditing() };
}

function hiddenLayersNote(hidden: readonly OutputLayer[]): string {
  const layers = OUTPUT_LAYERS.filter((layer) => hidden.includes(layer));
  const plural = layers.length > 1 || layers[0] === 'overlays';
  return `${LIST.format(layers.map((layer) => LAYER_LABELS[layer]))} ${plural ? 'are' : 'is'} hidden.`;
}

/** An icon beside the name whose tooltip says what it means. A button, so the keyboard reaches it too. */
function OutputNote({ text, children }: { text: string; children: ReactNode }) {
  return (
    <Tooltip content={text} side="right">
      <Button.Icon variant="ghost" size="sm" label={text} className="-mx-0.5 cursor-default hover:bg-transparent data-popup-open:bg-transparent *:size-icon-md">{children}</Button.Icon>
    </Tooltip>
  );
}

/** The output's name, renamed in place, and an icon for each thing worth knowing about it. */
export function OutputName({ channel, status, renameRef }: OutputChannelEntry & { renameRef: Ref<RenameFieldHandle> }) {
  const { update } = useOutputChannelActions();
  const displays = useOutputChannelsStore((state) => state.displays);
  const problem = status.kind === 'unavailable' ? status.message : null;
  // The choice is kept while another feed is sent, which goes out whole.
  const hidesLayers = channel.input === 'show-program' && channel.hiddenLayers.length > 0;
  return (
    <span className="flex min-w-0 flex-1 items-center gap-2">
      <RenameField inProject={false} ref={renameRef} value={channel.name} onValueChange={(name) => update(channel.id, { name })} label="Name" className="w-auto text-label-md text-primary" />
      {problem ? <OutputNote text={problem}><Warning className="text-warning" /></OutputNote> : null}
      {hidesLayers ? <OutputNote text={hiddenLayersNote(channel.hiddenLayers)}><Stack className="text-tertiary" /></OutputNote> : null}
      {resolveDisplay(channel.destination, displays)?.hostsWorkbench
        ? <OutputNote text="LumaCast is on this display. The output covers it until you press Escape."><Info className="text-tertiary" /></OutputNote>
        : null}
      {/* Always here, so a problem that appears later is announced. */}
      <span role="status" className="sr-only">{problem}</span>
    </span>
  );
}

/** Status, on and off, and the settings that rarely change. Laid out by the caller. */
export function OutputActions({ channel, status, onRename }: OutputChannelEntry & { onRename: () => void }) {
  const { setEnabled } = useOutputChannelActions();
  return (
    <>
      {status.kind === 'off' ? null : <Badge tone={ndiOutputTone[status.kind]}>{STATUS_LABELS[status.kind]}</Badge>}
      <Switch aria-label={`${channel.name} on`} checked={status.kind !== 'off'} onCheckedChange={(enabled) => setEnabled(channel.id, enabled)} />
      <OutputMenu channel={channel} status={status} onRename={onRename} />
    </>
  );
}

/** What the output carries and where it goes. A choice applies at once. */
export function OutputRoute({ channel, size = 'md' }: { channel: OutputChannel; size?: 'sm' | 'md' }) {
  const { setInput } = useOutputChannelActions();
  return (
    <div className="flex min-w-0 items-center gap-2">
      <Select<OutputInput> aria-label="Input" size={size} className="min-w-0 flex-1 basis-0" value={channel.input} onValueChange={(next) => setInput(channel.id, next)}>
        <Select.Group label="Show">{SHOW_INPUTS.map(({ value, label }) => <Select.Option key={value} value={value}>{label}</Select.Option>)}</Select.Group>
        <Select.Group label="Stream">{STREAM_INPUTS.map(({ value, label }) => <Select.Option key={value} value={value}>{label}</Select.Option>)}</Select.Group>
      </Select>
      <ArrowRight aria-hidden="true" className="size-icon-md shrink-0 text-tertiary" />
      <DestinationSelect channel={channel} size={size} />
    </div>
  );
}

const DISPLAY_PREFIX = 'display:';

/** Every place the input can go, in one list: the connected displays, then NDI, then Stream. */
function DestinationSelect({ channel, size }: { channel: OutputChannel; size: 'sm' | 'md' }) {
  const { setDestination, setDisplay } = useOutputChannelActions();
  const channels = useOutputChannelsStore((state) => state.channels);
  const displays = useOutputChannelsStore((state) => state.displays);
  const { destination, id, input } = channel;
  const places = destinationsFor(input);
  const display = resolveDisplay(destination, displays);

  function handleChange(next: string) {
    if (next === 'ndi' || next === 'stream') setDestination(id, next);
    else setDisplay(id, next.slice(DISPLAY_PREFIX.length));
  }

  return (
    <Select
      aria-label="Send to"
      size={size}
      className="min-w-0 flex-1 basis-0"
      value={destination.kind === 'display' ? (display ? `${DISPLAY_PREFIX}${display.id}` : '') : destination.kind}
      placeholder={(destination.kind === 'display' && destination.displayName) || 'Choose a display'}
      onValueChange={handleChange}
    >
      {displays.length > 0 ? (
        <Select.Group label="Displays">
          {displays.map(({ id: displayId, name, width, height }) => (
            <Select.Option key={displayId} value={`${DISPLAY_PREFIX}${displayId}`} selectedLabel={name}>{`${name} · ${width} × ${height}`}</Select.Option>
          ))}
        </Select.Group>
      ) : null}
      {places.includes('ndi') ? <Select.Group label="Network"><Select.Option value="ndi" disabled={ndiSenderFor(id, channels) === null}>NDI</Select.Option></Select.Group> : null}
      {places.includes('stream') ? <Select.Group label="Stream"><Select.Option value="stream">Stream source</Select.Option></Select.Group> : null}
    </Select>
  );
}
