import { FloppyDisk, Pause, Play, Stop } from '@phosphor-icons/react';
import { Button, Select, TextField, type MenuEntry } from '@lumacast/ui';
import type { RecordingContainer, StreamProject, StreamRuntimeStatus, StreamServiceSettings } from '@lumacast/stream-model';
import { updateStreamServiceSettings, validateStreamServiceSettings } from '@lumacast/stream-model';
import { formatElapsed } from '../../shared/format-elapsed';
import { ndiFormatFps, ndiOutputFormat, sameNdiOutputFormat, type NdiOutputFormat } from '../../output/ndi-media';
import { ChannelCard, type ChannelState } from './channel-card';
import { CHANNEL_ICONS } from './channel-icons';
import { ChannelRunActions } from './channel-run-actions';
import { formatBytes, formatKbps, joinDetail } from './channel-format';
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

export interface NdiChannelCardProps {
  /** The sender name offered on the network. */
  name: string;
  onNameChange(name: string): void;
  /** NDI is not part of this build. */
  unavailable?: boolean;
  /** A Cast output currently owns Stream's single NDI sender. */
  inUse?: boolean;
  sending: boolean;
  starting: boolean;
  stopping: boolean;
  output?: Pick<StreamProject['output'], 'width' | 'height' | 'frameRate'>;
  activeFormat?: NdiOutputFormat | null;
  onStart(name: string): void;
  onStop(): void;
  onRemove?: () => void;
  /** Why the last send failed; shown until the next start. */
  error?: string | null;
}

const NDI_AUDIO_TRACK = 1;

/** The NDI channel: the sender name, start and stop. */
export function NdiChannelCard({ name, onNameChange, unavailable = false, inUse = false, sending, starting, stopping, output, activeFormat, onStart, onStop, onRemove, error }: NdiChannelCardProps) {
  const busy = sending || starting || stopping;
  const runState: ChannelState = unavailable || inUse ? 'disconnected' : sending ? 'live' : busy ? 'connecting' : 'ready';
  const state: ChannelState = error && runState === 'ready' ? 'failed' : runState;
  const needsRestart = Boolean(sending && activeFormat && output && !sameNdiOutputFormat(activeFormat, ndiOutputFormat(output)));
  const detail = sending && activeFormat ? `${activeFormat.width} × ${activeFormat.height} · ${ndiFormatFps(activeFormat)} FPS · Track ${NDI_AUDIO_TRACK}` : '';
  const trimmed = name.trim();
  const badge = unavailable || inUse ? 'Unavailable' : sending ? 'Sending' : stopping ? 'Stopping' : starting ? 'Starting' : undefined;
  return (
    <ChannelCard.Root state={state} aria-label="NDI">
      <ChannelCard.Header icon={CHANNEL_ICONS.ndi} name="NDI" status={badge} statusTone={sending ? 'success' : undefined} menu={removeEntries('ndi.remove', busy, onRemove)} />
      {unavailable ? null : <>
        <ChannelCard.Target>
          <TextField aria-label="NDI sender name" value={name} maxLength={128} disabled={busy} onValueChange={onNameChange} />
        </ChannelCard.Target>
        <ChannelCard.Actions>
          <ChannelRunActions name="NDI" state={runState} canStart={!inUse && Boolean(trimmed) && Boolean(output)} onStart={() => onStart(trimmed)} onStop={onStop} />
        </ChannelCard.Actions>
      </>}
      {inUse ? <ChannelCard.Detail>Stream NDI is in use by another output.</ChannelCard.Detail> : error ? <ChannelCard.Detail tone="error">{error}</ChannelCard.Detail> : detail ? <ChannelCard.Detail>{detail}</ChannelCard.Detail> : null}
      {needsRestart && <ChannelCard.Detail>Restart NDI to apply the Program format.</ChannelCard.Detail>}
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

export interface CustomServerChannelCardProps {
  settings: StreamServiceSettings;
  status: StreamRuntimeStatus;
  outputActive: boolean;
  startedAt: number | null;
  now: number;
  onGoLive(): void;
  onStop(): void;
  onOpenSettings(page: StreamSettingsPageId): void;
  onRemove?: () => void;
}

/** Show only the host. Paths, query options and user information can contain credentials. */
export function customServerName(server: string): string {
  try {
    if (/[\u0000-\u001f\u007f]/.test(server)) return 'Custom server';
    const url = new URL(server.trim());
    const supported = ['rtmp:', 'rtmps:', 'srt:', 'rist:'].includes(url.protocol);
    // Non-special URL schemes can retain percent escapes in the host.
    const safeHost = /^(?:[a-zA-Z0-9.-]+|\[[a-fA-F0-9:.]+\])$/.test(url.hostname);
    return supported && safeHost ? url.host : 'Custom server';
  } catch { return 'Custom server'; }
}

/** The custom server channel: the configured RTMP(S), SRT or RIST server, start and stop. */
export function CustomServerChannelCard({ settings, status, outputActive, startedAt, now, onGoLive, onStop, onOpenSettings, onRemove }: CustomServerChannelCardProps) {
  const running = status.state === 'connecting' || status.state === 'live';
  const configured = validateStreamServiceSettings(updateStreamServiceSettings(settings, { service: 'custom' })) === null;
  const state: ChannelState = status.state === 'live' ? 'live'
    : status.state === 'connecting' ? 'connecting'
      : status.state === 'error' ? 'failed'
        : configured ? 'ready' : 'disconnected';
  const badge = state === 'live' && startedAt !== null ? `Live ${formatElapsed(now - startedAt, 'full')}` : undefined;
  const detail = status.state === 'error' ? { tone: 'error' as const, text: status.message ?? 'Stream output failed.' }
    : status.state === 'connecting' ? { tone: 'default' as const, text: status.reconnectAttempt !== undefined ? `Reconnecting · attempt ${status.reconnectAttempt}` : 'Connecting to the server' }
      : status.state === 'live' ? { tone: 'default' as const, text: joinDetail([formatKbps(status.bitrateKbps)]) }
        : null;
  const menu: MenuEntry[] = [
    { id: 'custom.settings', label: 'Settings', onSelect: () => onOpenSettings('channels') },
    ...removeEntries('custom.remove', running || outputActive, onRemove),
  ];
  return (
    <ChannelCard.Root state={state} aria-label="Custom server">
      <ChannelCard.Header icon={CHANNEL_ICONS.custom} name="Custom server" status={badge} menu={menu} />
      {state === 'disconnected'
        ? <ChannelCard.Target><Button fullWidth onClick={() => onOpenSettings('channels')}>Connect</Button></ChannelCard.Target>
        : <>
          <ChannelCard.Target value={customServerName(settings.customServer)} />
          <ChannelCard.Actions>
            <ChannelRunActions name="Custom server" state={state} canStart={!outputActive} onStart={onGoLive} onStop={onStop} cancelsConnect={status.reconnectAttempt === undefined} />
          </ChannelCard.Actions>
        </>}
      {detail && detail.text ? <ChannelCard.Detail tone={detail.tone}>{detail.text}</ChannelCard.Detail> : null}
    </ChannelCard.Root>
  );
}
