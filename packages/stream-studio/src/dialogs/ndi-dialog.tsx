import { useEffect, useRef, useState } from 'react';
import { Field, Modal, Button, Select, TextField  } from '@lumacast/ui';
import { DEFAULT_STREAM_APP_NAME, type AudioTrack, StreamProject, NdiSource, StreamNdiAPI } from '@lumacast/stream-model';
import { ndiFormatFps, ndiOutputFormat, sameNdiOutputFormat, type NdiOutputFormat } from '../output/ndi-media';

export function NdiDialog({ api, appName = DEFAULT_STREAM_APP_NAME, mode, onClose, onSelect, sending, starting, stopping = false, inUse = false, onStart, onStop, output, activeFormat }: {
  api?: StreamNdiAPI;
  /** Names the default sender: `<appName> Program`. */
  appName?: string;
  mode: 'input' | 'output';
  onClose: () => void;
  onSelect: (source: NdiSource) => void;
  sending: boolean;
  starting: boolean;
  stopping?: boolean;
  inUse?: boolean;
  onStart: (name: string, track: AudioTrack) => Promise<void>;
  onStop: () => Promise<void>;
  output?: StreamProject['output'];
  activeFormat?: NdiOutputFormat | null;
}) {
  const [sources, setSources] = useState<NdiSource[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [name, setName] = useState(`${appName} Program`);
  const [track, setTrack] = useState<AudioTrack>(1);
  const generation = useRef(0);
  const discoveryPending = useRef(false);
  const discover = async () => {
    if (!api || discoveryPending.current) return;
    discoveryPending.current = true;
    const current = ++generation.current;
    setBusy(true); setError('');
    try {
      const found = await api.discover();
      if (current === generation.current) setSources(found);
    } catch (e) {
      if (current === generation.current) setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (current === generation.current) {
        discoveryPending.current = false;
        setBusy(false);
      }
    }
  };
  const discoverRef = useRef(discover);
  discoverRef.current = discover;
  useEffect(() => {
    const generationCounter = generation;
    if (mode === 'input') void discoverRef.current();
    return () => { generationCounter.current++; discoveryPending.current = false; };
  }, [api, mode]);
  const requestedFormat = output ? ndiOutputFormat(output) : null;
  const format = sending && activeFormat ? activeFormat : requestedFormat;
  const needsRestart = Boolean(sending && activeFormat && requestedFormat && !sameNdiOutputFormat(activeFormat, requestedFormat));
  return <Modal open onClose={onClose}  size="sm"><Modal.Header><Modal.Title>{mode === 'input' ? 'Add NDI source' : 'NDI Program output'}</Modal.Title></Modal.Header>
    <div className="flex min-h-0 flex-col gap-3 overflow-auto p-4">
      {!api ? <p role="alert">NDI is unavailable in this build.</p> : mode === 'input' ? <>
        <Button size="md" disabled={busy} onClick={() => void discover()}>{busy ? 'Finding sources…' : 'Refresh sources'}</Button>
        {!busy && !error && sources.length === 0 && <p>No NDI sources found on this network.</p>}
        {sources.map((source) => <Button key={`${source.name}:${source.urlAddress ?? ''}`} onClick={() => onSelect(source)}>{source.name}</Button>)}
      </> : <>
        <Field disabled={sending || starting || stopping}>
          <Field.Label>NDI name</Field.Label>
          <TextField value={name} onValueChange={setName} disabled={sending || starting || stopping} />
        </Field>
        <Field disabled={sending || starting || stopping}>
          <Field.Label>Audio track</Field.Label>
          <Select
            value={track}
            onValueChange={setTrack}
            disabled={sending || starting || stopping}
          >
            {([1, 2, 3, 4, 5, 6] as AudioTrack[]).map((value) => ({ value, label: `Track ${value}` })).map((option) => <Select.Option key={String(option.value)} value={option.value}>{option.label}</Select.Option>)}
          </Select>
        </Field>
        {format && <p>{format.width} × {format.height} · {ndiFormatFps(format)} FPS · Stereo</p>}
        <p role="status">{inUse ? 'Stream NDI is in use by another output.' : stopping ? 'Stopping NDI…' : sending ? 'Broadcasting Program over NDI' : starting ? 'Starting NDI…' : 'NDI output stopped'}</p>
        {needsRestart && <p>Restart NDI to apply the Program format.</p>}
        {sending || starting || stopping
          ? <Button disabled={stopping} onClick={() => void onStop()}>Stop NDI output</Button>
          : <Button disabled={inUse || !name.trim() || name.length > 128 || !output} onClick={() => void onStart(name, track)}>Start NDI output</Button>}
      </>}
      {error && <p role="alert">{error}</p>}
    </div>
  </Modal>;
}
