import { Suspense, lazy, useEffect, useRef } from 'react';
import { useToast } from '@lumacast/ui';
import type { NdiDiagnostics, NdiOutputName } from '@lumacast/protocol';
import { useNdi, useNdiDiagnostics } from '../../contexts/app-context';
import { NDI_TOOLS_URL, ndiFailure } from '../../utils/ndi-output-status';
import { setNdiAudioEnabledOutputs } from '../../runtime/ndi-audio-capture';

const NdiOutputs = lazy(() =>
  import('./ndi-outputs').then((module) => ({ default: module.NdiOutputs })),
);

const OUTPUT_NAMES: readonly NdiOutputName[] = ['audience', 'stage'];

/**
 * An output toggled on while the NDI runtime cannot load must not look "on".
 * Main reports the failure asynchronously through diagnostics, so after an
 * output is enabled the next diagnostics update that carries a runtime failure
 * switches the toggle back off and shows a persistent error with the install
 * link. A diagnostics snapshot that predates the toggle is ignored (a stale
 * `lastError` from an earlier attempt must not bounce a fresh enable).
 */
function useNdiRuntimeFailureGuard(): void {
  const { state: { outputState }, actions: { setOutputEnabled } } = useNdi();
  const diagnostics = useNdiDiagnostics();
  const { toast } = useToast();
  const baseline = useRef(new Map<NdiOutputName, NdiDiagnostics | null>());

  useEffect(() => {
    for (const name of OUTPUT_NAMES) {
      if (!outputState[name]) {
        baseline.current.delete(name);
        continue;
      }
      if (!baseline.current.has(name)) {
        baseline.current.set(name, diagnostics);
        continue;
      }
      if (diagnostics === baseline.current.get(name)) continue;
      const failure = ndiFailure(diagnostics);
      if (!failure) continue;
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
  useNdiRuntimeFailureGuard();

  useEffect(() => {
    const enabled = new Set<NdiOutputName>();
    if (outputState.audience) enabled.add('audience');
    setNdiAudioEnabledOutputs(enabled);

    return () => {
      setNdiAudioEnabledOutputs(new Set<NdiOutputName>());
    };
  }, [outputState.audience]);

  if (!outputState.audience && !outputState.stage) {
    return null;
  }

  return (
    <Suspense fallback={null}>
      <NdiOutputs />
    </Suspense>
  );
}
