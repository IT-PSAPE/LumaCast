import { SpeakerHigh, SpeakerSlash } from '@phosphor-icons/react';
import { Button, EmptyState, Label, Slider, cn, dbToGain } from '@lumacast/ui';
import type { RemoteStudioCommand, RemoteStudioMixerInput } from '@lumacast/stream-model';
import { METER_FLOOR_DB, linearToDb } from '../audio/audio-meter-model';
import { useRemoteValue } from './use-remote-value';

const toDb = (volume: number) => Math.round(linearToDb(volume) * 10) / 10;
const toVolume = (db: number) => db <= METER_FLOOR_DB ? 0 : dbToGain(db);
const dbLabel = (db: number) => db <= METER_FLOOR_DB ? '−∞ dB' : `${db.toFixed(1).replace('-', '−')} dB`;

function MixerRow({ input, locked, onCommand }: { input: RemoteStudioMixerInput; locked: boolean; onCommand: (command: RemoteStudioCommand) => void }) {
  const { sourceId, name, volume, muted } = input;
  const [db, setDb] = useRemoteValue(toDb(volume), (next) => onCommand({ type: 'setMixer', sourceId, volume: toVolume(next) }));
  return (
    <li className="flex min-w-0 flex-col gap-1.5">
      <div className="flex min-w-0 items-center justify-between gap-2">
        <Label.sm tone="primary" title={name}>{name}</Label.sm>
        <Label.sm tone="muted" className="shrink-0 tabular-nums">{dbLabel(db)}</Label.sm>
      </div>
      <div className="flex min-w-0 items-center gap-2">
        {/* The host's fader ends at 0 dB; only a channel already boosted there needs the room above it. */}
        <Slider className="min-w-0 flex-1" aria-label={`${name} volume`} min={METER_FLOOR_DB} max={Math.max(0, Math.ceil(toDb(volume)))} step={0.1}
          value={db} valueText={dbLabel(db)} disabled={locked} onValueChange={setDb} />
        <Button.Icon size="md" label={muted ? `Unmute ${name}` : `Mute ${name}`} className={cn(muted && 'text-error')} disabled={locked}
          onClick={() => onCommand({ type: 'setMixer', sourceId, muted: !muted })}>
          {muted ? <SpeakerSlash /> : <SpeakerHigh />}
        </Button.Icon>
      </div>
    </li>
  );
}

export function RemoteMixer({ inputs, locked, onCommand }: { inputs: readonly RemoteStudioMixerInput[]; locked: boolean; onCommand: (command: RemoteStudioCommand) => void }) {
  if (inputs.length === 0) return <EmptyState.Root fill><EmptyState.Title>No audio sources</EmptyState.Title></EmptyState.Root>;
  return (
    <ul className="flex flex-col gap-4 p-3" aria-label="Mixer">
      {inputs.map((input) => <MixerRow key={input.sourceId} input={input} locked={locked} onCommand={onCommand} />)}
    </ul>
  );
}
