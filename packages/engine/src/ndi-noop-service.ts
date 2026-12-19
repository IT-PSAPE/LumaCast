import { ndiOutputRecord } from '@lumacast/protocol';
import type { NdiDiagnostics, NdiOutputConfig, NdiOutputConfigMap, NdiOutputName, NdiOutputState } from '@lumacast/protocol';
import type { NdiServiceLike } from './ndi-protocol';

/**
 * Used as a fallback when the NDI utility process can't be started — the rest
 * of the app stays usable; only NDI output is disabled.
 */
export class NoopNdiService implements NdiServiceLike {
  private outputConfigs: NdiOutputConfigMap;
  private readonly state: NdiOutputState = ndiOutputRecord(() => false);
  private readonly errorMessage: string;
  private readonly hostRestartRequired: boolean;

  constructor(outputConfigs: NdiOutputConfigMap, errorMessage: string, options: { hostRestartRequired?: boolean } = {}) {
    this.outputConfigs = outputConfigs;
    this.errorMessage = errorMessage;
    this.hostRestartRequired = options.hostRestartRequired ?? false;
  }

  getOutputState(): NdiOutputState {
    return { ...this.state };
  }

  getOutputConfigs(): NdiOutputConfigMap {
    return { ...this.outputConfigs };
  }

  getDiagnostics(): NdiDiagnostics {
    return {
      outputState: this.getOutputState(),
      outputConfig: { ...this.outputConfigs.audience },
      outputConfigs: this.getOutputConfigs(),
      runtimeLoaded: false,
      runtimePath: null,
      activeSender: null,
      senders: ndiOutputRecord(() => null),
      availabilityDrops: ndiOutputRecord(() => ({ outputDisabled: 0, senderUnavailable: 0 })),
      sourceStatus: 'idle',
      lastError: this.errorMessage,
      ...(this.hostRestartRequired ? { hostRestartRequired: true } : {}),
    };
  }

  setOutputEnabled(_name: NdiOutputName, _enabled: boolean): NdiOutputState {
    return this.getOutputState();
  }

  updateOutputConfig(name: NdiOutputName, config: Partial<NdiOutputConfig>): NdiOutputConfigMap {
    this.outputConfigs = {
      ...this.outputConfigs,
      [name]: { ...this.outputConfigs[name], ...config },
    };
    return this.getOutputConfigs();
  }

  receiveFrame(): void {
    // Silently dropped — NDI output is unavailable.
  }

  receiveAudioFrame(): void {
    // Silently dropped — NDI output is unavailable.
  }

  onOutputStateChanged(): () => void {
    return () => undefined;
  }

  onDiagnosticsChanged(): () => void {
    return () => undefined;
  }

  onFrameReleased(): () => void {
    return () => undefined;
  }

  flushBlackoutAndDestroy(): void {
    // No sender to blackout.
  }

  destroy(): void {
    // Nothing to tear down.
  }
}
