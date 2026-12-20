import { useMemo } from 'react';
import type { NdiOutputName } from '@lumacast/protocol';
import type { NdiOutputStatus } from '../../utils/ndi-output-status';
import { useNdiOutputStatus } from '../app-context';
import { useAppStore } from '../app-store';
import { destinationsFor, isRequiredChannel, MAX_OUTPUT_CHANNELS, ndiSenderFor, nextChannelName, usesNativeNdi, type OutputChannel, type OutputDestination, type OutputDestinationKind, type OutputInput } from './output-channels';
import { useOutputChannelsStore, type OutputReport } from './output-channels-store';

/** One reading for every kind of output, so the toolbar, the status bar and the settings cannot disagree. */
export type OutputStatus = NdiOutputStatus & { missedFrames?: number };

export interface OutputChannelEntry {
  channel: OutputChannel;
  status: OutputStatus;
}

function windowStatus(active: boolean, report: OutputReport | undefined): OutputStatus {
  if (!active) return { kind: 'off' };
  if (!report) return { kind: 'ready' };
  return report.kind === 'live' ? report : { ...report, reason: 'error' };
}

export function useOutputChannels(): readonly OutputChannelEntry[] {
  const channels = useOutputChannelsStore((state) => state.channels);
  const activeIds = useOutputChannelsStore((state) => state.activeIds);
  const reports = useOutputChannelsStore((state) => state.reports);
  const ndiStatus = useNdiOutputStatus();
  return useMemo(() => channels.map((channel) => ({
    channel,
    status: usesNativeNdi(channel)
      ? ndiStatus[channel.destination.sender]
      : windowStatus(activeIds.has(channel.id), reports[channel.id]),
  })), [activeIds, channels, ndiStatus, reports]);
}

function destinationOf(kind: OutputDestinationKind, channel: OutputChannel, channels: readonly OutputChannel[]): OutputDestination | null {
  if (kind === channel.destination.kind) return channel.destination;
  if (kind === 'display') return { kind, displayId: null, displayName: null };
  if (kind === 'stream') return { kind };
  const sender = ndiSenderFor(channel.id, channels);
  return sender ? { kind, sender } : null;
}

export interface OutputChannelActions {
  setEnabled: (id: string, enabled: boolean) => void;
  toggle: (id: string) => void;
  update: (id: string, patch: Partial<Pick<OutputChannel, 'name' | 'hiddenLayers' | 'autoStart'>>) => void;
  setInput: (id: string, input: OutputInput) => void;
  setDestination: (id: string, kind: OutputDestinationKind) => void;
  setDisplay: (id: string, displayId: string) => void;
  /** Returns the new channel's id, or null when there is no room for another. */
  add: () => string | null;
  remove: (id: string) => void;
}

/** The sender Show's frames use, or null for a channel drawn in this window. */
function nativeSender(channel: OutputChannel): NdiOutputName | null {
  return usesNativeNdi(channel) ? channel.destination.sender : null;
}

// All channel actions share the queue, including actions from different mounted
// controls. Native IPC updates the app store only after main acknowledges it.
let pendingAction: Promise<void> | null = null;

function runChannelAction(action: () => void | Promise<void>): void | Promise<void> {
  const result = pendingAction ? pendingAction.then(action) : action();
  if (!result) return;
  const task = result.then(() => undefined, () => undefined);
  pendingAction = task;
  void task.then(() => { if (pendingAction === task) pendingAction = null; });
  return result;
}

function queueChannelAction(action: () => void | Promise<void>): void {
  try {
    const result = runChannelAction(action);
    if (result) void result.catch((error: unknown) => { console.error('[outputs] Channel action failed:', error); });
  } catch (error) {
    console.error('[outputs] Channel action failed:', error);
  }
}

const channelStore = useOutputChannelsStore.getState;
const findChannel = (id: string) => channelStore().channels.find((channel) => channel.id === id);

function channelIsOn(channel: OutputChannel): boolean {
  const sender = nativeSender(channel);
  return sender ? useAppStore.getState().ndiOutputState[sender] : channelStore().activeIds.has(channel.id);
}

function switchChannel(channel: OutputChannel, enabled: boolean): void | Promise<void> {
  const sender = nativeSender(channel);
  if (sender) {
    return useAppStore.getState().setNdiOutputEnabled(sender, enabled).then(() => {
      if (useAppStore.getState().ndiOutputState[sender] !== enabled) {
        throw new Error(`NDI sender ${sender} did not switch ${enabled ? 'on' : 'off'}`);
      }
    });
  }
  channelStore().setActive(channel.id, enabled);
}

/** Also used by the agent so a command cannot race a route change in the controls. */
export function setOutputChannelEnabled(id: string, enabled: boolean): Promise<Readonly<Record<string, boolean>>>;
export function setOutputChannelEnabled(id: string, enabled: boolean, canSwitch: () => boolean): Promise<Readonly<Record<string, boolean>> | null>;
export async function setOutputChannelEnabled(id: string, enabled: boolean, canSwitch?: () => boolean): Promise<Readonly<Record<string, boolean>> | null> {
  let result: Readonly<Record<string, boolean>> | null = null;
  await runChannelAction(async () => {
    // A queued agent command may have been cancelled or need fresh approval.
    // Release the channel queue before the caller asks for permission.
    if (canSwitch && !canSwitch()) return;
    const channel = findChannel(id);
    if (!channel) throw new Error(`There is no ${id} output; it was removed`);
    await switchChannel(channel, enabled);
    result = nativeSender(channel) ? useAppStore.getState().ndiOutputState : { [id]: enabled };
  });
  return result;
}

export function useOutputChannelActions(): OutputChannelActions {
  return useMemo(() => {
    const store = channelStore;
    const find = findChannel;
    const replace = (next: OutputChannel) => {
      const before = find(next.id);
      if (!before) return;
      // A channel that is on stays on over its new route: the old sender or window must not be left running.
      const moves = channelIsOn(before) && nativeSender(before) !== nativeSender(next);
      const save = () => store().saveChannels(store().channels.map((channel) => (channel.id === next.id ? next : channel)));
      if (!moves) { save(); return; }
      const stopped = switchChannel(before, false);
      if (stopped) return stopped.then(() => { save(); return switchChannel(next, true); });
      save();
      return switchChannel(next, true);
    };
    return {
      setEnabled: (id, enabled) => queueChannelAction(() => { const channel = find(id); if (channel) return switchChannel(channel, enabled); }),
      toggle: (id) => queueChannelAction(() => { const channel = find(id); if (channel) return switchChannel(channel, !channelIsOn(channel)); }),
      update: (id, patch) => queueChannelAction(() => { const channel = find(id); if (channel) return replace({ ...channel, ...patch }); }),
      setInput: (id, input) => queueChannelAction(() => {
        const channel = find(id);
        if (!channel) return;
        const destination = destinationsFor(input).includes(channel.destination.kind) ? channel.destination : destinationOf('display', channel, store().channels)!;
        return replace({ ...channel, input, destination });
      }),
      setDestination: (id, kind) => queueChannelAction(() => {
        const channel = find(id);
        const destination = channel && destinationOf(kind, channel, store().channels);
        if (channel && destination && destinationsFor(channel.input).includes(kind)) return replace({ ...channel, destination });
      }),
      setDisplay: (id, displayId) => queueChannelAction(() => {
        const channel = find(id);
        const display = store().displays.find((candidate) => candidate.id === displayId);
        if (channel && display) return replace({ ...channel, destination: { kind: 'display', displayId, displayName: display.name } });
      }),
      add: () => {
        const { channels } = store();
        if (channels.length >= MAX_OUTPUT_CHANNELS) return null;
        const id = crypto.randomUUID();
        store().saveChannels([...channels, {
          id, name: nextChannelName(channels), input: 'show-program', hiddenLayers: [],
          destination: { kind: 'display', displayId: null, displayName: null }, autoStart: true,
        }]);
        return id;
      },
      remove: (id) => queueChannelAction(() => {
        const channel = find(id);
        if (!channel || isRequiredChannel(id)) return;
        const remove = () => store().saveChannels(store().channels.filter((candidate) => candidate.id !== id));
        if (!channelIsOn(channel)) { remove(); return; }
        const stopped = switchChannel(channel, false);
        if (stopped) return stopped.then(remove);
        remove();
      }),
    };
  }, []);
}
