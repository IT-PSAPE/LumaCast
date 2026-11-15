import { AudioMixerEngine } from '../../../../apps/stream/renderer/audio/audio-mixer';
import { defaultAudioMonitoring } from '../../../../apps/stream/shared/desktop-api';

declare global {
  interface Window {
    __streamAudioMonitorProof?: { status: 'running' | 'passed' | 'failed'; result?: unknown; error?: string };
  }
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function rms(analyser: AnalyserNode): number {
  const samples = new Float32Array(analyser.fftSize);
  analyser.getFloatTimeDomainData(samples);
  let squareSum = 0;
  for (const sample of samples) squareSum += sample * sample;
  return Math.sqrt(squareSum / samples.length);
}

function dominantTone(analyser: AnalyserNode, sampleRate: number, frequency: number): number {
  const samples = new Float32Array(analyser.fftSize);
  analyser.getFloatTimeDomainData(samples);
  const coefficient = 2 * Math.cos((2 * Math.PI * frequency) / sampleRate);
  let previous = 0;
  let previousPrevious = 0;
  let windowSum = 0;
  for (let index = 0; index < samples.length; index += 1) {
    const window = 0.5 - 0.5 * Math.cos((2 * Math.PI * index) / (samples.length - 1));
    windowSum += window;
    const current = samples[index]! * window + coefficient * previous - previousPrevious;
    previousPrevious = previous;
    previous = current;
  }
  const power = previous * previous + previousPrevious * previousPrevious - coefficient * previous * previousPrevious;
  return (2 * Math.sqrt(Math.max(0, power))) / windowSum;
}

async function waitFor(condition: () => boolean, label: string): Promise<void> {
  const deadline = performance.now() + 5_000;
  while (!condition()) {
    if (performance.now() >= deadline) throw new Error(`Timed out waiting for ${label}.`);
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
}

async function measureAfterSettling(analyser: AnalyserNode): Promise<{ rms: number; toneAmplitude: number }> {
  await new Promise((resolve) => setTimeout(resolve, 180));
  return { rms: rms(analyser), toneAmplitude: dominantTone(analyser, analyser.context.sampleRate, 440) };
}

async function createAudioVideoClip(): Promise<string> {
  const canvas = document.createElement('canvas');
  canvas.width = 160;
  canvas.height = 90;
  const canvasContext = canvas.getContext('2d');
  assert(canvasContext && typeof canvas.captureStream === 'function' && typeof MediaRecorder === 'function',
    'Chromium MediaRecorder fixture generation is unavailable.');
  const videoStream = canvas.captureStream(20);
  const recordingContext = new AudioContext({ sampleRate: 48_000 });
  await recordingContext.resume();
  const oscillator = recordingContext.createOscillator();
  const toneGain = recordingContext.createGain();
  const audioDestination = recordingContext.createMediaStreamDestination();
  oscillator.frequency.value = 440;
  toneGain.gain.value = 0.2;
  oscillator.connect(toneGain).connect(audioDestination);
  oscillator.start();
  const audioVideoStream = new MediaStream([
    ...videoStream.getVideoTracks(),
    ...audioDestination.stream.getAudioTracks(),
  ]);
  const mimeType = 'video/webm;codecs=vp8,opus';
  assert(MediaRecorder.isTypeSupported(mimeType), `Chromium does not support ${mimeType}.`);
  const chunks: Blob[] = [];
  const recorder = new MediaRecorder(audioVideoStream, { mimeType });
  const recorded = new Promise<Blob>((resolve, reject) => {
    recorder.ondataavailable = (event) => { if (event.data.size > 0) chunks.push(event.data); };
    recorder.onerror = (event) => reject(event.error ?? new Error('MediaRecorder failed.'));
    recorder.onstop = () => resolve(new Blob(chunks, { type: mimeType }));
  });
  let frame = 0;
  const draw = () => {
    canvasContext.fillStyle = frame % 2 === 0 ? '#102030' : '#304050';
    canvasContext.fillRect(0, 0, canvas.width, canvas.height);
    frame += 1;
    if (recorder.state === 'recording') requestAnimationFrame(draw);
  };
  recorder.start(100);
  draw();
  await new Promise((resolve) => setTimeout(resolve, 4_000));
  recorder.stop();
  const blob = await recorded;
  oscillator.stop();
  videoStream.getTracks().forEach((track) => track.stop());
  audioVideoStream.getTracks().forEach((track) => track.stop());
  await recordingContext.close();
  assert(blob.size > 10_000, `MediaRecorder returned an unexpectedly small clip (${blob.size} bytes).`);
  return URL.createObjectURL(blob);
}

async function proveAudioPath(): Promise<void> {
  window.__streamAudioMonitorProof = { status: 'running' };
  const clipUrl = await createAudioVideoClip();
  const context = new AudioContext({ sampleRate: 48_000 });
  const monitorDestination = context.createMediaStreamDestination();
  const monitorAnalyser = context.createAnalyser();
  monitorAnalyser.fftSize = 4096;
  const monitorInput = context.createMediaStreamSource(monitorDestination.stream);
  const monitorSink = context.createGain();
  monitorSink.gain.value = 0;
  monitorInput.connect(monitorAnalyser);
  monitorAnalyser.connect(monitorSink).connect(context.destination);
  const mixer = new AudioMixerEngine({ context, monitorDestination });
  const clip = document.querySelector<HTMLVideoElement>('#clip');
  assert(clip, 'The video element is missing.');
  clip.src = clipUrl;
  clip.muted = false;
  await new Promise<void>((resolve, reject) => {
    if (clip.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) return resolve();
    clip.addEventListener('canplay', () => resolve(), { once: true });
    clip.addEventListener('error', () => reject(new Error(`The audio-video clip could not be decoded (${clip.error?.code ?? 'unknown'}).`)), { once: true });
  });
  await mixer.addMediaElement('clip', clip, {
    volume: 1,
    muted: false,
    balance: 0,
    audioMonitoring: defaultAudioMonitoring('media', 'video'),
    audioTracks: [1],
    programActive: true,
  });
  await mixer.resume();
  await clip.play();
  await waitFor(() => !clip.paused && clip.currentTime > 0.2, 'the clip to play');

  const programAnalyser = context.createAnalyser();
  programAnalyser.fftSize = 4096;
  const programInput = context.createMediaStreamSource(mixer.destinationFor(1).stream);
  const programSink = context.createGain();
  programSink.gain.value = 0;
  programInput.connect(programAnalyser);
  programAnalyser.connect(programSink).connect(context.destination);

  const defaults = {
    monitor: await measureAfterSettling(monitorAnalyser),
    program: await measureAfterSettling(programAnalyser),
  };
  assert(defaults.monitor.rms > 0.025 && defaults.monitor.toneAmplitude > 0.08, `Default monitor route has no 440 Hz PCM: ${JSON.stringify(defaults.monitor)}.`);
  assert(defaults.program.rms > 0.025 && defaults.program.toneAmplitude > 0.08, `Program Track 1 has no 440 Hz PCM: ${JSON.stringify(defaults.program)}.`);

  mixer.setAudioMonitoring('clip', 'off');
  const explicitlyOff = {
    monitor: await measureAfterSettling(monitorAnalyser),
    program: await measureAfterSettling(programAnalyser),
  };
  assert(explicitlyOff.monitor.rms < 0.005, `Monitor Off still carries PCM: ${JSON.stringify(explicitlyOff.monitor)}.`);
  assert(explicitlyOff.program.rms > 0.025, `Monitor Off changed Program PCM: ${JSON.stringify(explicitlyOff.program)}.`);

  mixer.setAudioMonitoring('clip', 'monitor-only');
  const monitorOnly = {
    monitor: await measureAfterSettling(monitorAnalyser),
    program: await measureAfterSettling(programAnalyser),
  };
  assert(monitorOnly.monitor.rms > 0.025, `Monitor Only removed local monitor PCM: ${JSON.stringify(monitorOnly.monitor)}.`);
  assert(monitorOnly.program.rms < 0.005, `Monitor Only leaked PCM into Program: ${JSON.stringify(monitorOnly.program)}.`);

  mixer.setAudioMonitoring('clip', 'monitor-and-output');
  mixer.setProgramActive('clip', false);
  const outsideProgram = {
    monitor: await measureAfterSettling(monitorAnalyser),
    program: await measureAfterSettling(programAnalyser),
  };
  assert(!clip.paused && !clip.ended, 'Audio isolation must be measured while the clip is still playing.');
  assert(outsideProgram.monitor.rms < 0.005 && outsideProgram.program.rms < 0.005,
    `A playing clip outside Program leaked PCM: ${JSON.stringify(outsideProgram)}.`);

  await mixer.setMonitoringDevice('');
  window.__streamAudioMonitorProof = {
    status: 'passed',
    result: {
      contextState: context.state,
      sampleRate: context.sampleRate,
      decodedVideoWidth: clip.videoWidth,
      currentTime: clip.currentTime,
      defaults,
      explicitlyOff,
      monitorOnly,
      outsideProgram,
      defaultSinkSelectionResolved: true,
    },
  };
  clip.pause();
  await mixer.close();
  URL.revokeObjectURL(clipUrl);
}

void proveAudioPath().catch((error: unknown) => {
  window.__streamAudioMonitorProof = { status: 'failed', error: error instanceof Error ? error.message : String(error) };
});
