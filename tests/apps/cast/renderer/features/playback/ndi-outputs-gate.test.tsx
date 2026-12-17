import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, waitFor } from '@testing-library/react';

const mocks = vi.hoisted(() => ({
  outputState: {
    audience: false,
    stage: false,
  },
  setNdiAudioEnabledOutputs: vi.fn(),
  diagnostics: null as unknown,
  setOutputEnabled: vi.fn(),
  toast: vi.fn(),
}));

vi.mock('@lumacast/ui', () => ({
  useToast: () => ({ toast: mocks.toast }),
}));

vi.mock('../../../../../../apps/cast/renderer/contexts/app-context', () => ({
  useNdiOutputStatus: vi.fn(),
  useNdi: () => ({
    state: { outputState: { ...mocks.outputState } },
    actions: { setOutputEnabled: mocks.setOutputEnabled },
  }),
  useNdiDiagnostics: () => mocks.diagnostics,
}));

vi.mock('../../../../../../apps/cast/renderer/runtime/ndi-audio-capture', () => ({
  setNdiAudioEnabledOutputs: mocks.setNdiAudioEnabledOutputs,
}));

vi.mock('../../../../../../apps/cast/renderer/features/playback/ndi-outputs', () => ({
  NdiOutputs: () => <div data-testid="ndi-outputs" />,
}));

const { DEFAULT_OUTPUT_CHANNELS, useOutputChannelsStore } = await import('../../../../../../apps/cast/renderer/contexts/output-channels');
const { NdiOutputsGate } = await import('../../../../../../apps/cast/renderer/features/playback/ndi-outputs-gate');

beforeEach(() => {
  vi.clearAllMocks();
  mocks.outputState.audience = false;
  mocks.outputState.stage = false;
  mocks.diagnostics = null;
  useOutputChannelsStore.setState({ channels: DEFAULT_OUTPUT_CHANNELS });
});

afterEach(() => {
  cleanup();
});

describe('NdiOutputsGate', () => {
  it('skips the lazy capture tree while all NDI outputs are disabled', () => {
    const { queryByTestId } = render(<NdiOutputsGate />);
    expect(queryByTestId('ndi-outputs')).toBeNull();
    expect(Array.from(mocks.setNdiAudioEnabledOutputs.mock.calls[0][0] as Set<string>)).toEqual([]);
  });

  it('mounts the lazy capture tree once any output is enabled and unmounts it again when all outputs go idle', async () => {
    mocks.outputState.audience = true;
    const view = render(<NdiOutputsGate />);

    await waitFor(() => expect(view.queryByTestId('ndi-outputs')).not.toBeNull());
    expect(Array.from(mocks.setNdiAudioEnabledOutputs.mock.calls.at(-1)?.[0] as Set<string>)).toEqual(['audience']);

    mocks.outputState.audience = false;
    view.rerender(<NdiOutputsGate />);

    await waitFor(() => expect(view.queryByTestId('ndi-outputs')).toBeNull());
    expect(Array.from(mocks.setNdiAudioEnabledOutputs.mock.calls.at(-1)?.[0] as Set<string>)).toEqual([]);
  });

  it('sends sound with Program on whichever sender carries it, and never with Preview or Stage', async () => {
    const [audience, stage] = DEFAULT_OUTPUT_CHANNELS;
    useOutputChannelsStore.setState({ channels: [{ ...audience!, input: 'show-preview' }, { ...stage!, input: 'show-program' }] });
    mocks.outputState.audience = true;
    mocks.outputState.stage = true;
    render(<NdiOutputsGate />);

    await waitFor(() => expect(mocks.setNdiAudioEnabledOutputs).toHaveBeenCalled());
    expect(Array.from(mocks.setNdiAudioEnabledOutputs.mock.calls.at(-1)?.[0] as Set<string>)).toEqual(['stage']);
  });

  it('clears audience audio routing when the gate unmounts from an enabled state', async () => {
    mocks.outputState.audience = true;
    const view = render(<NdiOutputsGate />);

    await waitFor(() => expect(view.queryByTestId('ndi-outputs')).not.toBeNull());
    view.unmount();

    expect(Array.from(mocks.setNdiAudioEnabledOutputs.mock.calls.at(-1)?.[0] as Set<string>)).toEqual([]);
  });

  describe('runtime failure guard', () => {
    const diag = (over: Record<string, unknown>) => ({ runtimeLoaded: true, lastError: null, senders: {}, ...over });

    it('switches an output back off and shows the install error when the runtime is missing', async () => {
      mocks.diagnostics = diag({});
      mocks.outputState.audience = true;
      const view = render(<NdiOutputsGate />);
      expect(mocks.setOutputEnabled).not.toHaveBeenCalled();

      mocks.diagnostics = diag({ runtimeLoaded: false, lastError: 'Unable to load NDI runtime. Tried: x' });
      view.rerender(<NdiOutputsGate />);

      await waitFor(() => expect(mocks.setOutputEnabled).toHaveBeenCalledWith('audience', false));
      const toast = mocks.toast.mock.calls[0][0];
      expect(toast.title).toBe('NDI runtime not found');
      expect(toast.tone).toBe('error');
      expect(toast.action.label).toBe('Get NDI Tools');
    });

    it('ignores a failure snapshot that predates the toggle', () => {
      mocks.diagnostics = diag({ runtimeLoaded: false, lastError: 'stale' });
      mocks.outputState.audience = true;
      render(<NdiOutputsGate />);
      expect(mocks.setOutputEnabled).not.toHaveBeenCalled();
      expect(mocks.toast).not.toHaveBeenCalled();
    });

    it('does nothing for an output that is off, whatever diagnostics say', () => {
      mocks.diagnostics = diag({ runtimeLoaded: false, lastError: 'x' });
      const view = render(<NdiOutputsGate />);
      mocks.diagnostics = diag({ runtimeLoaded: false, lastError: 'y' });
      view.rerender(<NdiOutputsGate />);
      expect(mocks.setOutputEnabled).not.toHaveBeenCalled();
    });
  });
});
