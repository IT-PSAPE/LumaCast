import { Suspense, useEffect, useMemo, useRef } from 'react';
import { useToast } from '@lumacast/ui';
import { NDI_OUTPUT_NAMES, type NdiDiagnostics, type NdiOutputName } from '@lumacast/protocol';
import { useNdi, useNdiDiagnostics } from '../../contexts/app-context';
import { useOutputChannelsStore, usesNativeNdi } from '../../contexts/output-channels';
import { lazyAhead } from '../../utils/lazy-ahead';
import { NDI_TOOLS_URL, ndiFailure } from '../../utils/ndi-output-status';
import { setNdiAudioEnabledOutputs } from '../../runtime/ndi-audio-capture';

const NdiOutputs = lazyAhead(() => import('./ndi-outputs').then((module) => module.NdiOutputs));

/**
 * Main reports failures asynchronously through diagnostics. A new runtime
 * failure switches the output off. An exhausted host needs an app restart,
 * including when its outputs are already off.
 */
function useNdiRuntimeFailureGuard(): void {
  const { state: { outputState }, actions: { setOutputEnabled } } = useNdi();
  const diagnostics = useNdiDiagnostics();
  const { toast } = useToast();
  const baseline = useRef(new Map<NdiOutputName, NdiDiagnostics | null>());
  const notifiedHostFailure = useRef<NdiDiagnostics | null>(null);

  useEffect(() => {
    const failure = ndiFailure(diagnostics);
    if (failure?.reason === 'host-restart-required') {
      if (notifiedHostFailure.current !== diagnostics) {
        notifiedHostFailure.current = diagnostics;
        toast({
          id: 'ndi-host-restart-required',
          tone: 'error',
          duration: null,
          title: 'NDI output service stopped',
          description: failure.message ?? 'Restart LumaCast to use NDI outputs again.',
        });
      }
      return;
    }
    for (const name of NDI_OUTPUT_NAMES) {
      if (!outputState[name]) {
        baseline.current.delete(name);
        continue;
      }
      if (!baseline.current.has(name)) {
        baseline.current.set(name, diagnostics);
        continue;
      }
      if (diagnostics === baseline.current.get(name)) continue;
      if (failure?.reason !== 'runtime-missing') continue;
      baseline.current.delete(name);
      setOutputEnabled(name, false);
      toast({
        id: 'ndi-runtime-missing',
        tone: 'error',
        title: 'NDI runtime not found',
        description: 'Install NDI Tools, then turn the output on again. The output has been switched off.',
        action: { label: 'Get NDI Tools', onClick: () => { window.open(NDI_TOOLS_URL, '_blank', 'noopener'); } },
      });
    }
  }, [diagnostics, outputState, setOutputEnabled, toast]);
}

export function NdiOutputsGate() {
  const { state: { outputState } } = useNdi();
  const hostGeneration = useNdiDiagnostics()?.hostGeneration;
  const channels = useOutputChannelsStore((state) => state.channels);
  useNdiRuntimeFailureGuard();

  const sending = useMemo(
    () => channels.filter(usesNativeNdi).filter((channel) => outputState[channel.destination.sender]),
    [channels, outputState],
  );
  // Program's sound goes with its picture. Preview and Stage are silent.
  const audibleKey = sending.filter(({ input }) => input === 'show-program').map(({ destination }) => destination.sender).join();

  useEffect(() => {
    setNdiAudioEnabledOutputs(new Set(NDI_OUTPUT_NAMES.filter((name) => audibleKey.split(',').includes(name))));

    return () => {
      setNdiAudioEnabledOutputs(new Set<NdiOutputName>());
    };
  // A host exit invalidates direct ports even when the audible outputs are unchanged.
  }, [audibleKey, hostGeneration]);

  if (sending.length === 0) return null;

  return (
    <Suspense fallback={null}>
      <NdiOutputs channels={sending} />
    </Suspense>
  );
}
