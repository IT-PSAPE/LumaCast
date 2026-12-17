import type { StreamSource } from '@lumacast/stream-model';

type RoutedSource = Pick<StreamSource, 'muted' | 'audioMonitoring'>;
type RouteSettings = Required<RoutedSource>;

/** Where a mixer channel goes: the Program output, the operator's monitor device, both or neither. */
export function channelRoute({ muted, audioMonitoring = 'off' }: RoutedSource): { output: boolean; monitor: boolean } {
  return { output: !muted && audioMonitoring !== 'monitor-only', monitor: !muted && audioMonitoring !== 'off' };
}

/** Takes the channel off or onto Program. The operator keeps hearing it if they were; with neither left it is muted. */
export function toggleChannelOutput(source: RoutedSource): RouteSettings {
  const { output, monitor } = channelRoute(source);
  if (output) return monitor ? { muted: false, audioMonitoring: 'monitor-only' } : { muted: true, audioMonitoring: 'off' };
  // A channel muted elsewhere comes back with the monitoring it had.
  return { muted: false, audioMonitoring: (source.audioMonitoring ?? 'off') === 'off' ? 'off' : 'monitor-and-output' };
}

/** Starts or stops sending the channel to the operator's monitor device, leaving Program alone. */
export function toggleChannelMonitor(source: RoutedSource): RouteSettings {
  const { output, monitor } = channelRoute(source);
  if (monitor) return { muted: !output, audioMonitoring: 'off' };
  return { muted: false, audioMonitoring: output ? 'monitor-and-output' : 'monitor-only' };
}
