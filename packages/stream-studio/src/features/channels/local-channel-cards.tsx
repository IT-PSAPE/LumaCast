import { FloppyDisk, Pause, Play, Stop } from '@phosphor-icons/react';
import { Button, Select, type MenuEntry } from '@lumacast/ui';
import type { RecordingContainer, StreamProject } from '@lumacast/stream-model';
import { ChannelCard, type ChannelState } from './channel-card';
import { CHANNEL_ICONS } from './channel-icons';
import { ChannelRunActions } from './channel-run-actions';
import { formatBytes, joinDetail } from './channel-format';
import type { StreamSettingsPageId } from './settings-page-id';

function removeEntries(id: string, disabled: boolean, onRemove: (() => void) | undefined): MenuEntry[] {
  return onRemove ? [{ separator: true }, { id, label: 'Remove', danger: true, disabled, onSelect: onRemove }] : [];
}

const CONTAINER_LABELS: Record<RecordingContainer, string> = { mkv: 'MKV', mp4: 'MP4', webm: 'WebM' };

export interface RecordingChannelCardProps {
  output: Pick<StreamProject['output'], 'recordingContainer' | 'height' | 'frameRate'>;
  onContainerChange(container: RecordingContainer): void;
  startedAt: number | null;
  pausedAt: number | null;
  finalizing: boolean;
  /** Recording clock, already net of pauses. */
  duration: string;
  /** Bytes written so far, when the host reports it. */
  writtenBytes?: number | null;
  freeDiskBytes?: number | null;
  /** Another start/stop task is running. */
  working: boolean;
  onStart(): void;
  onPause(): void;
  onResume(): void;
  onStop(): void;
  onShowRecordings(): void;
  /** Why the last recording failed; shown until the next start. */
  error?: string | null;
  onOpenSettings(page: StreamSettingsPageId): void;
  onRemove?: () => void;
}

/** The Recording channel: format and size, start, pause, resume, stop. */
export function RecordingChannelCard({ output, onContainerChange, startedAt, pausedAt, finalizing, duration, writtenBytes, freeDiskBytes, working, onStart, onPause, onResume, onStop, onShowRecordings, onOpenSettings, onRemove, error }: RecordingChannelCardProps) {
  const recording = startedAt !== null;
  const runState: ChannelState = finalizing ? 'connecting' : !recording ? 'ready' : pausedAt === null ? 'live' : 'paused';
  const state: ChannelState = error && runState === 'ready' ? 'failed' : runState;
  const size = `${output.height}p${Number(output.frameRate.toFixed(2))}`;
  const label = (container: RecordingContainer) => `${CONTAINER_LABELS[container]} · ${size}`;
  const free = formatBytes(freeDiskBytes);
  const written = formatBytes(writtenBytes);
  const detail = joinDetail([recording ? written : null, free ? `${free} free` : null]);
  const badge = finalizing ? 'Finalizing' : state === 'live' ? `Rec ${duration}` : state === 'paused' ? `Paused ${duration}` : undefined;
  const menu: MenuEntry[] = [
    { id: 'recording.folder', label: 'Show recordings', onSelect: onShowRecordings },
    { id: 'recording.settings', label: 'Settings', onSelect: () => onOpenSettings('recording') },
    ...removeEntries('recording.remove', recording || finalizing, onRemove),
  ];
  return (
    <ChannelCard.Root state={state} aria-label="Recording">
      <ChannelCard.Header icon={CHANNEL_ICONS.recording} name="Recording" status={badge} menu={menu} />
      <ChannelCard.Target>
        <Select aria-label="Recording format" value={output.recordingContainer} disabled={recording || finalizing} onValueChange={onContainerChange}>
          {(Object.keys(CONTAINER_LABELS) as RecordingContainer[]).map((container) => <Select.Option key={container} value={container}>{label(container)}</Select.Option>)}
        </Select>
      </ChannelCard.Target>
      <ChannelCard.Actions>
        {state === 'live' ? <Button.Icon size="lg" label="Pause recording" onClick={onPause}><Pause /></Button.Icon> : null}
        {state === 'paused' ? <Button.Icon size="lg" label="Resume recording" onClick={onResume}><Play /></Button.Icon> : null}
        {recording
          ? <Button.Icon variant="danger" size="lg" label="Stop recording" onClick={onStop}><Stop /></Button.Icon>
          : <Button.Icon size="lg" label="Start recording" disabled={working || finalizing} onClick={onStart}><Play /></Button.Icon>}
      </ChannelCard.Actions>
      {error ? <ChannelCard.Detail tone="error">{error}</ChannelCard.Detail> : detail ? <ChannelCard.Detail>{detail}</ChannelCard.Detail> : null}
    </ChannelCard.Root>
  );
}

const REPLAY_LENGTHS = [5, 15, 30, 60];

export interface ReplayBufferChannelCardProps {
  seconds: number;
  onSecondsChange(seconds: number): void;
  startedAt: number | null;
  canSave: boolean;
  working: boolean;
  onStart(): void;
  onStop(): void;
  onSave(): void;
  onOpenSettings(page: StreamSettingsPageId): void;
  onRemove?: () => void;
  /** Why the buffer failed to start, stopped, or could not save; shown until the next attempt. */
  error?: string | null;
}

/** The Replay buffer channel: its length, start, save the last seconds, stop. */
export function ReplayBufferChannelCard({ seconds, onSecondsChange, startedAt, canSave, working, onStart, onStop, onSave, onOpenSettings, onRemove, error }: ReplayBufferChannelCardProps) {
  const running = startedAt !== null;
  const state: ChannelState = running ? 'live' : error ? 'failed' : 'ready';
  const lengths = REPLAY_LENGTHS.includes(seconds) ? REPLAY_LENGTHS : [...REPLAY_LENGTHS, seconds].sort((a, b) => a - b);
  const menu: MenuEntry[] = [
    { id: 'replay.settings', label: 'Settings', onSelect: () => onOpenSettings('recording') },
    ...removeEntries('replay.remove', running, onRemove),
  ];
  return (
    <ChannelCard.Root state={state} aria-label="Replay buffer">
      <ChannelCard.Header icon={CHANNEL_ICONS.replay} name="Replay buffer" status={running ? 'On' : undefined} statusTone={running ? 'success' : undefined} menu={menu} />
      <ChannelCard.Target>
        <Select aria-label="Replay buffer length" value={String(seconds)} disabled={running} onValueChange={(value) => onSecondsChange(Number(value))}>
          {lengths.map((value) => <Select.Option key={value} value={String(value)}>{`Last ${value} seconds`}</Select.Option>)}
        </Select>
      </ChannelCard.Target>
      <ChannelCard.Actions>
        {running ? <Button.Icon size="lg" label="Save replay" disabled={!canSave || working} onClick={onSave}><FloppyDisk /></Button.Icon> : null}
        <ChannelRunActions name="Replay buffer" state={running ? 'live' : 'ready'} canStart={!working} onStart={onStart} onStop={onStop} />
      </ChannelCard.Actions>
      {error ? <ChannelCard.Detail tone="error">{error}</ChannelCard.Detail> : null}
    </ChannelCard.Root>
  );
}
