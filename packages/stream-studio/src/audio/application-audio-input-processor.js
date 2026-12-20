// Two 20 ms packets provide headroom after a real underrun. Startup remains
// immediate, and the existing five-packet transport window bounds recovery.
const REBUFFER_FRAMES = 1920;
const RAMP_FRAMES = 64;

class StreamApplicationAudioInput extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buffers = [];
    this.offset = 0;
    this.queuedFrames = 0;
    this.playing = true;
    this.rebufferWait = 0;
    this.hasPlayed = false;
    this.fadeIn = 0;
    this.fadeOut = 0;
    this.lastLeft = 0;
    this.lastRight = 0;
    this.sequence = 0;
    this.stopped = false;
    this.ready = false;
    this.port.onmessage = ({ data }) => {
      if (this.stopped) return;
      if (data?.type === 'stop') { this.stop(); return; }
      // These wire bounds match shared/application-audio-transport.ts. Keeping
      // receipts until consumption also bounds undelivered MessagePort tasks.
      if (data?.type !== 'pcm' || data.sequence !== this.sequence + 1
        || !(data.buffer instanceof ArrayBuffer) || data.buffer.byteLength === 0
        || data.buffer.byteLength > 7680 || data.buffer.byteLength % 8
        || this.buffers.length >= 5 || sampleRate !== 48000) {
        this.port.postMessage({ type: 'error' });
        this.stop();
        return;
      }
      this.sequence = data.sequence;
      this.buffers.push({ samples: new Float32Array(data.buffer), sequence: data.sequence });
      this.queuedFrames += data.buffer.byteLength / 8;
    };
  }

  stop() {
    this.stopped = true;
    this.buffers = [];
    this.offset = 0;
    this.queuedFrames = 0;
    this.port.close();
  }

  process(_inputs, outputs) {
    if (this.stopped) return false;
    if (!this.ready) {
      this.ready = true;
      this.port.postMessage({ type: 'ready' });
    }
    const output = outputs[0];
    const left = output?.[0];
    const right = output?.[1];
    if (!left) return true;
    left.fill(0);
    right?.fill(0);
    let frame = 0;
    while (frame < left.length) {
      if (!this.playing) {
        // Short packets can occupy the entire credit window or stop arriving.
        // Resume after one packet interval so neither case holds credit forever.
        if (this.queuedFrames >= REBUFFER_FRAMES || this.buffers.length >= 5
          || (this.queuedFrames > 0 && this.rebufferWait >= REBUFFER_FRAMES / 2)) {
          this.playing = true;
          this.rebufferWait = 0;
          this.fadeIn = RAMP_FRAMES;
          this.fadeOut = 0;
        } else {
          if (this.queuedFrames > 0) this.rebufferWait += left.length - frame;
          this.fadeToSilence(left, right, frame);
          break;
        }
      }
      const packet = this.buffers[0];
      if (!packet) {
        if (this.hasPlayed) {
          this.playing = false;
          this.rebufferWait = 0;
          this.fadeOut = RAMP_FRAMES;
          this.fadeToSilence(left, right, frame);
        }
        break;
      }
      const count = Math.min(left.length - frame, (packet.samples.length - this.offset) / 2);
      for (let end = frame + count; frame < end; frame += 1) {
        const gain = this.fadeIn > 0 ? (RAMP_FRAMES - --this.fadeIn) / RAMP_FRAMES : 1;
        this.lastLeft = packet.samples[this.offset++] * gain;
        this.lastRight = packet.samples[this.offset++] * gain;
        left[frame] = this.lastLeft;
        if (right) right[frame] = this.lastRight;
      }
      this.hasPlayed = true;
      this.queuedFrames -= count;
      if (this.offset === packet.samples.length) {
        this.buffers.shift();
        this.offset = 0;
        this.port.postMessage({ type: 'consumed', sequence: packet.sequence });
      }
    }
    return true;
  }

  fadeToSilence(left, right, start) {
    for (let frame = start; frame < left.length && this.fadeOut > 0; frame += 1) {
      const gain = this.fadeOut-- / RAMP_FRAMES;
      left[frame] = this.lastLeft * gain;
      if (right) right[frame] = this.lastRight * gain;
    }
  }
}

registerProcessor('stream-application-audio-input', StreamApplicationAudioInput);
