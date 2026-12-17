import { useRef, type CSSProperties, type ReactNode } from 'react';
import { DotsThree, Network, Pause, Play, Broadcast, SlidersHorizontal, Square, FloppyDisk } from '@phosphor-icons/react';
import { Panel, Button, DropdownMenu, Label, StatusDot } from '@lumacast/ui';
import { DATA_LOSS_LABEL } from '../chrome/live-indicator';
import { dockMenuEntries } from './dock-header';
import { useFocusHandoff } from '../shared/use-focus-handoff';
import type { StreamRuntimeStatus } from '@lumacast/stream-model';
import './controls-dock.css';

export interface ControlsDockProps {
  ndiSending: boolean;
  ndiStarting?: boolean;
  ndiStopping?: boolean;
  onOpenNdiOutput: () => void;
  style?: CSSProperties;
  /** Rule on the trailing edge between neighbouring docks. Default `end`; the last dock passes `none`. */
  divider?: 'none' | 'end';
  resizer?: ReactNode;
  onHide: () => void;
  working: boolean;
  streamingStartDisabled?: boolean;
  streamOutputs: Array<{ id: string; label: string; status: StreamRuntimeStatus; duration: string }>;
  onGoLive: () => void;
  /** A selected destination is not running yet: keep Start Streaming available beside the outputs that are. */
  canStartMore?: boolean;
  onStopStreaming: (outputId: string) => void;
  recordingFinalizing: boolean;
  recordingStartedAt: number | null;
  recordingPausedAt: number | null;
  onStartRecording: () => void;
  onPauseRecording: () => void;
  onResumeRecording: () => void;
  onStopRecording: () => void;
  replayBufferStartedAt: number | null;
  onStartReplayBuffer: () => void;
  onStopReplayBuffer: () => void;
  canSaveReplay: boolean;
  onSaveReplay: () => void;
  recordingDuration: string;
}

/** Tally wording: red Live, amber while connecting, and the reconnect attempt when an established stream dropped. */
export function outputStateLabel(label: string, status: StreamRuntimeStatus): string {
  if (status.state !== 'connecting') return `Live · ${label}`;
  return status.reconnectAttempt !== undefined ? `Reconnecting · ${label} · attempt ${status.reconnectAttempt}` : `Connecting · ${label}`;
}

export function ControlsDock({
  ndiSending,
  ndiStarting = false,
  ndiStopping = false,
  onOpenNdiOutput,
  style,
  divider = 'end',
  resizer,
  onHide,
  working,
  streamingStartDisabled = false,
  streamOutputs,
  onGoLive,
  canStartMore = false,
  onStopStreaming,
  recordingFinalizing,
  recordingStartedAt,
  recordingPausedAt,
  onStartRecording,
  onPauseRecording,
  onResumeRecording,
  onStopRecording,
  replayBufferStartedAt,
  onStartReplayBuffer,
  onStopReplayBuffer,
  canSaveReplay,
  onSaveReplay,
  recordingDuration,
}: ControlsDockProps) {
  const activeOutputs = streamOutputs.filter(({ status }) => status.state === 'live' || status.state === 'connecting');
  const failedOutputs = streamOutputs.filter(({ status }) => status.state === 'error');
  const streamSlotRef = useRef<HTMLDivElement>(null);
  const recordingSlotRef = useRef<HTMLDivElement>(null);
  const recordingState = recordingFinalizing ? 'finalizing' : recordingStartedAt === null ? 'idle' : recordingPausedAt === null ? 'recording' : 'paused';
  // Pause and Resume are the same node; only the transitions that replace the focused button need a handoff.
  const streamSlot = useFocusHandoff(streamSlotRef, activeOutputs.length === 0 ? 'idle' : 'active');
  const recordingSlot = useFocusHandoff(recordingSlotRef, recordingState === 'paused' ? 'recording' : recordingState);
  const ndiState = ndiStopping ? 'Stopping' : ndiStarting ? 'Starting' : ndiSending ? 'Active' : '';

  return (
    <Panel density="compact" divider={divider} className="relative row-start-1 controls-dock" style={style}>
      <Panel.Header data-dock-handle className="cursor-grab select-none">
        <Panel.HeaderContent>
          <SlidersHorizontal />
          <Label.sm tone="primary">Controls</Label.sm>
        </Panel.HeaderContent>
        <Panel.HeaderActions>
          <DropdownMenu trigger={<Button.Icon variant="ghost" size="md" label="Controls actions"><DotsThree /></Button.Icon>} entries={dockMenuEntries('Controls', [], onHide)} align="end" />
        </Panel.HeaderActions>
      </Panel.Header>

      <Panel.Body className="flex flex-col"><div className="control-body">
        <div className="control-rows">
          <div ref={streamSlotRef} tabIndex={-1} className="control-slot" {...streamSlot}>
            {activeOutputs.length === 0
              ? <Button className="control-row control-action control-primary" variant="success" disabled={working || streamingStartDisabled} onClick={onGoLive}><Broadcast className="size-icon-sm" />Start Streaming</Button>
              : <>{activeOutputs.map(({ id, label, status, duration }) => {
                const connecting = status.state === 'connecting';
                // A dropped established stream is stopped, not cancelled; Cancel is only for a first connect.
                const firstConnect = connecting && status.reconnectAttempt === undefined;
                const actionLabel = firstConnect ? `Cancel ${label}` : `Stop ${label}`;
                return (
                  <div className="control-output-row" key={id}>
                    <span className="control-output-state"><StatusDot tone={connecting ? 'warning' : 'error'} />{outputStateLabel(label, status)}</span>
                    {!connecting && <span className="control-duration" aria-label={`${label} duration`}>{duration}</span>}
                    <Button className="control-row-action control-output-action" variant="danger" size="sm" aria-label={actionLabel} onClick={() => onStopStreaming(id)}>
                      <Square weight="fill" className="size-icon-xs" />{firstConnect ? 'Cancel' : 'Stop'}
                    </Button>
                  </div>
                );
              })}
              {canStartMore && <Button className="control-row control-action control-primary" variant="success" disabled={working || streamingStartDisabled} onClick={onGoLive}><Broadcast className="size-icon-sm" />Start Streaming</Button>}</>}
          </div>

          {activeOutputs.some(({ status }) => status.dataLoss) && (
            <div className="control-output-warning" role="status">
              <StatusDot tone="warning" />
              <span>{DATA_LOSS_LABEL}</span>
            </div>
          )}

          {failedOutputs.map(({ id, label, status }) => (
            <div className="control-output-error" role="alert" key={`error-${id}`}>
              <StatusDot tone="error" />
              <span><strong>{label}</strong>{status.message ? ` · ${status.message}` : ' · Could not connect'}</span>
            </div>
          ))}

          <div ref={recordingSlotRef} tabIndex={-1} className="control-slot" {...recordingSlot}>
            {recordingFinalizing ? (
              <Button className="control-row control-action control-primary" disabled><StatusDot tone="error" size="md" />Finalizing recording…</Button>
            ) : recordingStartedAt === null ? (
              <Button className="control-row control-action control-primary" data-control="record" disabled={working} onClick={onStartRecording}><StatusDot tone="error" size="md" />Record</Button>
            ) : (
              <div className="control-recording-row">
                <span className="control-output-state"><StatusDot tone={recordingPausedAt === null ? 'error' : 'warning'} />{recordingPausedAt === null ? 'Recording' : 'Paused'}</span>
                <span className="control-duration" aria-label="Recording duration">{recordingDuration}</span>
                {recordingPausedAt === null
                  ? <Button className="control-row-action control-recording-action" size="sm" aria-label="Pause recording" onClick={onPauseRecording}><Pause weight="fill" className="size-icon-xs" />Pause</Button>
                  : <Button className="control-row-action control-recording-action" size="sm" aria-label="Resume recording" onClick={onResumeRecording}><Play weight="fill" className="size-icon-xs" />Resume</Button>}
                <Button className="control-row-action control-recording-stop" variant="danger" size="sm" aria-label="Stop recording" onClick={onStopRecording}><Square weight="fill" className="size-icon-xs" />Stop</Button>
              </div>
            )}
          </div>

          <Button className="control-row control-action" aria-haspopup="dialog" onClick={onOpenNdiOutput}>
            <Network className="size-icon-sm" />NDI output{ndiState ? ` · ${ndiState}` : ''}
          </Button>

          <Button className="control-row control-action" variant={replayBufferStartedAt === null ? 'default' : 'danger'} disabled={replayBufferStartedAt === null ? working : false} onClick={replayBufferStartedAt === null ? onStartReplayBuffer : onStopReplayBuffer}>
            {replayBufferStartedAt === null ? <><Broadcast className="size-icon-sm" />Start Replay Buffer</> : <><Square weight="fill" className="size-icon-xs" />Stop Replay Buffer</>}
          </Button>
          <Button className="control-row control-action" disabled={!canSaveReplay || working} onClick={onSaveReplay}><FloppyDisk className="size-icon-sm" />Save Replay</Button>
        </div>
      </div></Panel.Body>
      {resizer}
    </Panel>
  );
}
