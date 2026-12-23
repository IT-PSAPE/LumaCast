import { useState } from 'react';
import { Field, Modal, Button, Select, TextField  } from '@lumacast/ui';
import { DEFAULT_STREAM_APP_NAME, type AudioTrack, StreamProject, StreamNdiAPI } from '@lumacast/stream-model';
import { ndiFormatFps, ndiOutputFormat, sameNdiOutputFormat, type NdiOutputFormat } from '../output/ndi-media';

export function NdiDialog({ api, appName = DEFAULT_STREAM_APP_NAME, onClose, sending, starting, stopping = false, inUse = false, onStart, onStop, output, activeFormat }: {
  api?: StreamNdiAPI;
  /** Names the default sender: `<appName> Program`. */
  appName?: string;
  onClose: () => void;
  sending: boolean;
  starting: boolean;
  stopping?: boolean;
  inUse?: boolean;
  onStart: (name: string, track: AudioTrack) => Promise<void>;
  onStop: () => Promise<void>;
  output?: StreamProject['output'];
  activeFormat?: NdiOutputFormat | null;
}) {
  const [name, setName] = useState(`${appName} Program`);
  const [track, setTrack] = useState<AudioTrack>(1);
  const requestedFormat = output ? ndiOutputFormat(output) : null;
  const format = sending && activeFormat ? activeFormat : requestedFormat;
  const needsRestart = Boolean(sending && activeFormat && requestedFormat && !sameNdiOutputFormat(activeFormat, requestedFormat));
  return <Modal open onClose={onClose}  size="sm"><Modal.Header><Modal.Title>NDI Program output</Modal.Title></Modal.Header>
    <div className="flex min-h-0 flex-col gap-3 overflow-auto p-4">
      {!api ? <p role="alert">NDI is unavailable in this build.</p> : <>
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
    </div>
  </Modal>;
}
