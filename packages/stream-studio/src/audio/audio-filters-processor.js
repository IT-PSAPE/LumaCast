class LumaStreamAudioFilters extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.settings = {
      enabled: false,
      openThresholdDb: -26,
      closeThresholdDb: -32,
      attackMs: 10,
      holdMs: 150,
      releaseMs: 250,
      expanderEnabled: false,
      expanderThresholdDb: -40,
      expanderRatio: 2,
      expanderAttackMs: 10,
      expanderReleaseMs: 150,
      ...(options.processorOptions ?? {}),
    };
    this.open = true;
    this.holdSamples = 0;
    this.gain = 1;
    this.expanderGain = 1;
    this.updateCoefficients();
    this.port.onmessage = (event) => {
      this.settings = { ...this.settings, ...event.data };
      this.updateCoefficients();
    };
  }

  updateCoefficients() {
    const coefficient = (ms) => Math.exp(-1 / Math.max(1, sampleRate * ms / 1000));
    this.attackCoefficient = coefficient(this.settings.attackMs);
    this.releaseCoefficient = coefficient(this.settings.releaseMs);
    this.expanderAttackCoefficient = coefficient(this.settings.expanderAttackMs);
    this.expanderReleaseCoefficient = coefficient(this.settings.expanderReleaseMs);
  }

  process(inputs, outputs) {
    const input = inputs[0] ?? [];
    const output = outputs[0] ?? [];
    // The common case is transparent. Preserve the gain ramps when a filter
    // is disabled, then copy whole channels once the ramps have settled.
    if (!this.settings.enabled && !this.settings.expanderEnabled
      && Math.abs(1 - this.gain) < 1e-7 && Math.abs(1 - this.expanderGain) < 1e-7) {
      this.open = true;
      this.holdSamples = 0;
      this.gain = 1;
      this.expanderGain = 1;
      for (let channel = 0; channel < output.length; channel += 1) {
        if (input[channel]) output[channel].set(input[channel]);
        else output[channel].fill(0);
      }
      return true;
    }
    const sampleCount = output[0]?.length ?? 128;
    let energy = 0;
    let measuredSamples = 0;
    if (this.settings.enabled || this.settings.expanderEnabled) {
      for (const channel of input) {
        for (let index = 0; index < channel.length; index += 1) energy += channel[index] * channel[index];
        measuredSamples += channel.length;
      }
    }

    const levelDb = measuredSamples > 0 ? 10 * Math.log10(Math.max(1e-16, energy / measuredSamples)) : -160;
    if (!this.settings.enabled) {
      this.open = true;
      this.holdSamples = 0;
    } else if (levelDb >= this.settings.openThresholdDb) {
      this.open = true;
      this.holdSamples = Math.round(this.settings.holdMs * sampleRate / 1000);
    } else if (this.open) {
      if (levelDb >= this.settings.closeThresholdDb) this.holdSamples = Math.round(this.settings.holdMs * sampleRate / 1000);
      else {
        this.holdSamples -= sampleCount;
        if (this.holdSamples <= 0) this.open = false;
      }
    }

    const targetGain = this.open ? 1 : 0;
    const coefficient = this.open ? this.attackCoefficient : this.releaseCoefficient;
    const belowThresholdDb = levelDb - this.settings.expanderThresholdDb;
    const expanderAttenuationDb = this.settings.expanderEnabled && belowThresholdDb < 0
      ? Math.max(-60, belowThresholdDb * (this.settings.expanderRatio - 1))
      : 0;
    const targetExpanderGain = 10 ** (expanderAttenuationDb / 20);
    const expanderCoefficient = targetExpanderGain < this.expanderGain
      ? this.expanderAttackCoefficient : this.expanderReleaseCoefficient;
    for (let index = 0; index < sampleCount; index += 1) {
      this.gain = targetGain + (this.gain - targetGain) * coefficient;
      this.expanderGain = targetExpanderGain + (this.expanderGain - targetExpanderGain) * expanderCoefficient;
      const gain = this.gain * this.expanderGain;
      for (let channelIndex = 0; channelIndex < output.length; channelIndex += 1) {
        output[channelIndex][index] = (input[channelIndex]?.[index] ?? 0) * gain;
      }
    }
    return true;
  }
}

registerProcessor('lumastream-audio-filters', LumaStreamAudioFilters);
