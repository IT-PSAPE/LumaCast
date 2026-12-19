// @vitest-environment jsdom
import { createElement } from 'react';
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { NoopNdiService } from '@lumacast/engine';
import { createDefaultNdiOutputConfigs } from '@lumacast/protocol';
import { NdiOutputsGate } from '../../../apps/cast/renderer/features/playback/ndi-outputs-gate';
import { ndiFailure, ndiOutputStatusFromKey, ndiOutputStatusKey } from '../../../apps/cast/renderer/utils/ndi-output-status';

const fixture = vi.hoisted(() => ({
  outputState: { audience: false, stage: false, 'aux-1': false, 'aux-2': false },
  diagnostics: null as null | { runtimeLoaded: boolean; lastError: string | null; hostRestartRequired?: boolean; hostGeneration?: number },
  channels: [] as Array<{ input: string; destination: { sender: 'audience' } }>,
  setOutputEnabled: vi.fn(),
  setAudioOutputs: vi.fn(),
  toast: vi.fn(),
}));

vi.mock('@lumacast/ui', () => ({ useToast: () => ({ toast: fixture.toast }) }));
vi.mock('../../../apps/cast/renderer/contexts/app-context', () => ({
  useNdi: () => ({ state: { outputState: fixture.outputState }, actions: { setOutputEnabled: fixture.setOutputEnabled } }),
  useNdiDiagnostics: () => fixture.diagnostics,
}));
vi.mock('../../../apps/cast/renderer/contexts/output-channels', () => ({
  useOutputChannelsStore: () => fixture.channels,
  usesNativeNdi: () => true,
}));
vi.mock('../../../apps/cast/renderer/runtime/ndi-audio-capture', () => ({ setNdiAudioEnabledOutputs: fixture.setAudioOutputs }));
vi.mock('../../../apps/cast/renderer/features/playback/ndi-outputs', () => ({ NdiOutputs: () => null }));

beforeEach(() => {
  fixture.outputState = { audience: false, stage: false, 'aux-1': false, 'aux-2': false };
  fixture.diagnostics = null;
  fixture.channels = [];
  fixture.setOutputEnabled.mockClear();
  fixture.setAudioOutputs.mockClear();
  fixture.toast.mockClear();
});
afterEach(cleanup);

it('shows a persistent restart notice while outputs are off and again on retry', () => {
  const view = render(createElement(NdiOutputsGate));
  fixture.diagnostics = {
    runtimeLoaded: false, hostRestartRequired: true,
    lastError: 'NDI output service stopped after repeated crashes. Restart LumaCast to use NDI outputs again.',
  };
  view.rerender(createElement(NdiOutputsGate));
  expect(fixture.toast).toHaveBeenLastCalledWith(expect.objectContaining({
    id: 'ndi-host-restart-required', tone: 'error', duration: null,
    description: expect.stringMatching(/restart lumacast/i),
  }));
  expect(fixture.toast).toHaveBeenLastCalledWith(expect.not.objectContaining({ action: expect.anything() }));
  expect(fixture.setOutputEnabled).not.toHaveBeenCalled();
  fixture.diagnostics = { ...fixture.diagnostics };
  view.rerender(createElement(NdiOutputsGate));
  expect(fixture.toast).toHaveBeenCalledTimes(2);
});

it('shows startup failure guidance without treating optional NDI as a failed host', () => {
  const configs = createDefaultNdiOutputConfigs();
  const optional = new NoopNdiService(configs, 'NDI disabled');
  fixture.diagnostics = optional.getDiagnostics();
  const view = render(createElement(NdiOutputsGate));
  expect(fixture.toast).not.toHaveBeenCalled();
  expect(optional.getDiagnostics().hostRestartRequired).toBeUndefined();

  const failed = new NoopNdiService(configs,
    'NDI output service could not start. Restart LumaCast to use NDI outputs again.',
    { hostRestartRequired: true });
  fixture.diagnostics = failed.getDiagnostics();
  view.rerender(createElement(NdiOutputsGate));
  expect(fixture.toast).toHaveBeenCalledWith(expect.objectContaining({
    id: 'ndi-host-restart-required', tone: 'error', duration: null,
    description: expect.stringMatching(/restart lumacast/i),
  }));
  expect(fixture.toast).toHaveBeenCalledTimes(1);
  expect(fixture.setOutputEnabled).not.toHaveBeenCalled();
});

it('continues to switch off a newly failed output and offer NDI Tools for a missing runtime', () => {
  const view = render(createElement(NdiOutputsGate));
  fixture.outputState = { ...fixture.outputState, audience: true };
  view.rerender(createElement(NdiOutputsGate));
  fixture.diagnostics = { runtimeLoaded: false, lastError: 'Runtime missing' };
  view.rerender(createElement(NdiOutputsGate));
  expect(fixture.setOutputEnabled).toHaveBeenCalledWith('audience', false);
  expect(fixture.toast).toHaveBeenCalledWith(expect.objectContaining({
    id: 'ndi-runtime-missing', title: 'NDI runtime not found',
    action: expect.objectContaining({ label: 'Get NDI Tools' }),
  }));
});

it('preserves the host failure reason through status keys', () => {
  const failure = ndiFailure({ runtimeLoaded: false, hostRestartRequired: true, lastError: 'Restart LumaCast' });
  expect(failure?.reason).toBe('host-restart-required');
  expect(ndiOutputStatusFromKey(ndiOutputStatusKey(failure!))).toEqual(failure);
  expect(ndiFailure({ runtimeLoaded: false, lastError: 'Runtime missing' })?.reason).toBe('runtime-missing');
});

it('resets audio transport on host generation changes without toggling the output', async () => {
  fixture.outputState = { ...fixture.outputState, audience: true };
  fixture.channels = [{ input: 'show-program', destination: { sender: 'audience' } }];
  fixture.diagnostics = { runtimeLoaded: true, lastError: null, hostGeneration: 0 };
  const view = render(createElement(NdiOutputsGate));
  await act(async () => {});
  expect(fixture.setAudioOutputs).toHaveBeenLastCalledWith(new Set(['audience']));
  fixture.setAudioOutputs.mockClear();
  fixture.diagnostics = { runtimeLoaded: false, lastError: null, hostGeneration: 1 };
  view.rerender(createElement(NdiOutputsGate));
  expect(fixture.setAudioOutputs).toHaveBeenNthCalledWith(1, new Set());
  expect(fixture.setAudioOutputs).toHaveBeenNthCalledWith(2, new Set(['audience']));
  expect(fixture.setOutputEnabled).not.toHaveBeenCalled();
});
