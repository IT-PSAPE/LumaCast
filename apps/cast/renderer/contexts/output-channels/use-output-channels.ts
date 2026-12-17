import { useMemo } from 'react';
import type { NdiOutputName } from '@lumacast/protocol';
import type { NdiOutputStatus } from '../../utils/ndi-output-status';
import { useNdi, useNdiOutputStatus } from '../app-context';
import { destinationsFor, isRequiredChannel, MAX_OUTPUT_CHANNELS, ndiSenderFor, nextChannelName, usesNativeNdi, type OutputChannel, type OutputDestination, type OutputDestinationKind, type OutputInput } from './output-channels';
import { useOutputChannelsStore, type OutputReport } from './output-channels-store';

/** One reading for every kind of output, so the toolbar, the status bar and the settings cannot disagree. */
export type OutputStatus = NdiOutputStatus;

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

export function useOutputChannelActions(): OutputChannelActions {
  const { state: { outputState }, actions: { setOutputEnabled } } = useNdi();
  return useMemo(() => {
    const store = useOutputChannelsStore.getState;
    const find = (id: string) => store().channels.find((channel) => channel.id === id);
    const isOn = (channel: OutputChannel) => {
      const sender = nativeSender(channel);
      return sender ? outputState[sender] : store().activeIds.has(channel.id);
    };
    const switchTo = (channel: OutputChannel, enabled: boolean) => {
      const sender = nativeSender(channel);
      if (sender) setOutputEnabled(sender, enabled); else store().setActive(channel.id, enabled);
    };
    const replace = (next: OutputChannel) => {
      const before = find(next.id);
      if (!before) return;
      // A channel that is on stays on over its new route: the old sender or window must not be left running.
      const moves = isOn(before) && nativeSender(before) !== nativeSender(next);
      if (moves) switchTo(before, false);
      store().saveChannels(store().channels.map((channel) => (channel.id === next.id ? next : channel)));
      if (moves) switchTo(next, true);
    };
    return {
      setEnabled: (id, enabled) => { const channel = find(id); if (channel) switchTo(channel, enabled); },
      toggle: (id) => { const channel = find(id); if (channel) switchTo(channel, !isOn(channel)); },
      update: (id, patch) => { const channel = find(id); if (channel) replace({ ...channel, ...patch }); },
      setInput: (id, input) => {
        const channel = find(id);
        if (!channel) return;
        const destination = destinationsFor(input).includes(channel.destination.kind) ? channel.destination : destinationOf('display', channel, store().channels)!;
        replace({ ...channel, input, destination });
      },
      setDestination: (id, kind) => {
        const channel = find(id);
        const destination = channel && destinationOf(kind, channel, store().channels);
        if (channel && destination) replace({ ...channel, destination });
      },
      setDisplay: (id, displayId) => {
        const channel = find(id);
        const display = store().displays.find((candidate) => candidate.id === displayId);
        if (channel && display) replace({ ...channel, destination: { kind: 'display', displayId, displayName: display.name } });
      },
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
      remove: (id) => {
        const channel = find(id);
        if (!channel || isRequiredChannel(id)) return;
        switchTo(channel, false);
        store().saveChannels(store().channels.filter((candidate) => candidate.id !== id));
      },
    };
  }, [outputState, setOutputEnabled]);
}
