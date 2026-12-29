import { useEffect } from 'react';
import { useOutputChannelActions, useOutputChannelsStore } from '../contexts/output-channels';
import { castApi } from '../runtime/cast-gateway';
import { readableError } from '../runtime/readable-error';
import { registerOutputBindings, useNativeShortcuts } from '../runtime/native-shortcuts';

export function OutputShortcuts() {
  const channels = useOutputChannelsStore(state => state.channels);
  const { toggle } = useOutputChannelActions();
  useEffect(() => {
    if (!castApi.setOutputShortcuts) return;
    const current = useNativeShortcuts.getState().outputs;
    const bindings = Object.fromEntries(channels.filter(({ id }) => Object.hasOwn(current, id)).map(({ id }) => [id, current[id]]));
    if (!Object.keys(current).length) return;
    void registerOutputBindings(bindings).catch(error => useNativeShortcuts.setState({ outputError: readableError(error) }));
  }, [channels]);
  useEffect(() => castApi.onOutputShortcut?.(id => {
    const { capturing, outputs } = useNativeShortcuts.getState();
    if (!capturing && Object.hasOwn(outputs, id) && useOutputChannelsStore.getState().channels.some(channel => channel.id === id)) toggle(id);
  }), [toggle]);
  return null;
}
