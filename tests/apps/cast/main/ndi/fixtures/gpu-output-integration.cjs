'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { app, BrowserWindow } = require('electron');
const profilePath = process.env.NDI_GPU_PROFILE_DIR;
assert.ok(profilePath && path.isAbsolute(profilePath), 'Run the GPU fixture through test:ndi-gpu with its private profile');
fs.mkdirSync(profilePath, { recursive: true });
app.setPath('userData', profilePath);
app.setPath('sessionData', profilePath);
const root = path.resolve(__dirname, '../../../../../..');
const { NdiGpuOutput, NdiServiceProxy } = require(path.join(root, 'node_modules/.cache/ndi-gpu-integration/manager.cjs'));
let service, output;
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(check, label) {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) { if (check()) return; await delay(25); }
  console.error('GPU output state', [...(output?.outputs?.values() ?? [])].map((entry) => ({ name: entry.snapshot.name, ready: entry.ready, committed: !!entry.committed, queue: entry.queue.report() })));
  throw new Error(`Timed out: ${label}; ${JSON.stringify(service?.getDiagnostics())}`);
}
function snapshot(name, color, revisionId) {
  return { name, revisionId, scene: { width: 1920, height: 1080, slide: { id: 'gpu-test-slide', background: { type: 'color', color } }, nodes: [] }, binding: { currentSlideText: null, nextSlideText: null, slideNotes: null, timerReadings: {} }, layerVideo: null };
}
async function run() {
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'lumacast-ndi-gpu-'));
  const frames = path.join(temporary, 'frames.ndjson');
  process.env.CAST_NDI_RUNTIME_PATH = path.join(root, 'tests/packages/ndi-native/fixtures/libndi_mock.dylib');
  process.env.NDI_MOCK_FRAME_REPORT_PATH = frames;
  service = new NdiServiceProxy({ hostModulePath: path.join(root, 'apps/cast/out/main/ndi-host.js'), outputConfigs: { audience: { senderName: 'GPU integration audience', withAlpha: false }, stage: { senderName: 'GPU integration stage', withAlpha: true } }, onOutputConfigsChanged: () => output?.invalidate() });
  output = new NdiGpuOutput(service, path.join(root, 'apps/cast/out/main'));
  await until(() => service.getGpuTransport()?.supported, 'native GPU support');
  service.setOutputEnabled('audience', true); service.setOutputEnabled('stage', true);
  output.publish(snapshot('audience', '#ff0000', 'integration-red'));
  output.publish(snapshot('stage', 'rgba(255,0,0,0.5)', 'integration-alpha'));
  // Simulate a lost initial paint; a static scene must recover without new scene IPC.
  for (const entry of output.outputs.values()) {
    const offer = entry.queue.offer.bind(entry.queue); let first = true;
    entry.queue.offer = (frame) => { if (first) { first = false; frame.release(); } else offer(frame); };
  }
  await until(() => (service.getDiagnostics().senders.audience?.performance.framesSent ?? 0) > 2 && (service.getDiagnostics().senders.stage?.performance.framesSent ?? 0) > 2, 'both shared texture outputs');
  const stats = service.getDiagnostics();
  assert.equal(stats.senders.audience.performance.bytesReceived, 0);
  assert.equal(stats.senders.audience.performance.cacheCopyBytes, 0);
  assert.ok(stats.senders.audience.performance.framesReplayed > 0, 'static output must replay the native cache');
  const reports = fs.readFileSync(frames, 'utf8').trim().split('\n').map(JSON.parse);
  const uyvy = reports.find((frame) => frame.fourCC === 0x59565955);
  const uyva = reports.find((frame) => frame.fourCC === 0x41565955);
  assert.ok(uyvy, 'Chromium opaque frame must reach the NDI SDK as UYVY');
  assert.ok(uyva, 'Chromium alpha frame must reach the NDI SDK as UYVA');
  assert.equal(uyvy.width, 1920); assert.equal(uyvy.height, 1080); assert.equal(uyvy.stride, 3840);
  assert.ok(Math.abs(uyvy.uyvy1 - 63) <= 2, 'rendered red luma');
  assert.ok(Math.abs(uyva.alphaFirst - 128) <= 2, 'rendered alpha');
  const audienceWindow = BrowserWindow.getAllWindows().find((win) => new URL(win.webContents.getURL()).searchParams.get('output') === 'audience');
  assert.ok(audienceWindow);
  await audienceWindow.webContents.executeJavaScript(`(() => {
    const canvas = document.querySelector('canvas'); const context = canvas.getContext('2d'); let tick = 0;
    window.__gpuAnimation = true;
    function draw() { if (!window.__gpuAnimation) return; context.fillStyle = 'rgb(' + (tick++ % 256) + ',0,255)'; context.fillRect(0,0,canvas.width,canvas.height); requestAnimationFrame(draw); }
    draw();
  })()`);
  const initial = service.getDiagnostics().senders.audience.performance.framesCaptured;
  await delay(2500);
  const completed = service.getDiagnostics().senders.audience.performance;
  assert.ok(completed.framesCaptured - initial >= 35, 'moving Chromium frames should reach native output continuously');
  console.log('GPU integration measurements', JSON.stringify({ freshFrames: completed.framesCaptured-initial, seconds: 2.5, nativeSendP95Ms: completed.p95SendDurationMs, nativeReadbackAverageMs: completed.avgReadbackDurationMs, sendIntervalJitterMs: completed.sendIntervalJitterMs, jsPixelBytes: completed.bytesReceived }));
  await audienceWindow.webContents.executeJavaScript('window.__gpuAnimation = false');
  // Decode an actual 1080p/30 clip through the production layer-video path.
  // Its independent source player supplies the same 100-ms snapshots as the
  // workbench, including a loop boundary during the measurement window.
  // Fixture: three seconds of FFmpeg testsrc, 1920x1080 at 30 fps, H.264
  // yuv420p (veryfast/CRF 32), no audio. No media tools are needed at test time.
  const videoUrl = pathToFileURL(path.join(__dirname, 'motion-1080p.mp4')).href;
  await audienceWindow.webContents.executeJavaScript(`(async () => {
    const originalCreate = document.createElement.bind(document);
    window.__videoSeeks = 0;
    window.__outputVideos = [];
    document.createElement = function(name, ...args) {
      const element = originalCreate(name, ...args);
      if (name === 'video') {
        window.__outputVideos.push(element);
        element.addEventListener('seeked', () => window.__videoSeeks++);
      }
      return element;
    };
    const source = originalCreate('video');
    source.src = ${JSON.stringify(videoUrl)};
    source.muted = true; source.loop = true;
    await source.play();
    window.__sourceVideo = source;
  })()`);
  const moving = snapshot('audience', '#000000', 'integration-video');
  // Keep one take attached throughout the clock updates to exercise repeated
  // snapshots while its workbench acknowledgement is delayed.
  moving.telemetry = { captureDurationMs: 0, readbackDurationMs: 0, skippedCaptures: 0,
    framesDroppedBackpressure: 0, correctiveFrameRetries: 0,
    takeKind: 'take', takeReason: 'sequential', takeSessionId: 'gpu-video',
    takeSequenceId: 1, takeIssuedAtMs: Date.now() };
  moving.scene.nodes = [{ id: '__layer_video', element: { id: '__layer_video', type: 'video', x: 0, y: 0, width: 1920, height: 1080, rotation: 0, opacity: 1, payload: { src: videoUrl, loop: true } }, visual: { borderRadius: 0 } }];
  const publishVideo = async () => {
    const state = await audienceWindow.webContents.executeJavaScript('({ currentTime: window.__sourceVideo.currentTime, observedAtMs: Date.now() })');
    output.publish({ ...moving, layerVideo: { src: videoUrl, ...state, playing: true, loop: true, playbackRate: 1 } });
  };
  await publishVideo();
  await delay(1000);
  const decodedBefore = await audienceWindow.webContents.executeJavaScript('window.__outputVideos.at(-1).getVideoPlaybackQuality().totalVideoFrames');
  const entry = output.outputs.get('audience');
  const refreshId = entry.refresh.id;
  const beforeVideo = entry.queue.report();
  const intervals = [];
  let lastAccepted = 0;
  const removeRelease = service.onFrameReleased((release) => {
    if (!release.accepted || !release.attemptId?.startsWith('integration-video:')) return;
    const now = Date.now();
    if (lastAccepted) intervals.push(now - lastAccepted);
    lastAccepted = now;
  });
  const measuredAt = Date.now();
  try {
    while (Date.now() - measuredAt < 5000) { await publishVideo(); await delay(100); }
  } finally { removeRelease(); }
  const seconds = (Date.now() - measuredAt) / 1000;
  const afterVideo = entry.queue.report();
  const freshFps = (afterVideo.sent - beforeVideo.sent) / seconds;
  const sortedIntervals = intervals.slice().sort((a, b) => a - b);
  const intervalP95Ms = sortedIntervals[Math.ceil(sortedIntervals.length * 0.95) - 1];
  const seeks = await audienceWindow.webContents.executeJavaScript('window.__videoSeeks');
  const decodedFrames = await audienceWindow.webContents.executeJavaScript('window.__outputVideos.at(-1).getVideoPlaybackQuality().totalVideoFrames') - decodedBefore;
  console.log('Decoded video integration measurements', JSON.stringify({ freshFps, decodedFrames, intervalP95Ms, maxIntervalMs: Math.max(...intervals), seeks, replaced: afterVideo.replaced - beforeVideo.replaced, failures: afterVideo.failed - beforeVideo.failed }));
  assert.equal(entry.refresh.id, refreshId, 'repeated take/clock snapshots must not restart capture');
  assert.equal(afterVideo.failed, beforeVideo.failed, 'decoded video must have no native submission failures');
  assert.ok(decodedFrames / seconds >= 24, 'source video must actually decode continuously');
  assert.ok(freshFps >= 24, 'decoded video with source synchronization must sustain at least 24 fresh fps');
  assert.ok(intervalP95Ms < 70, 'decoded video must avoid sustained multi-frame gaps');
  await audienceWindow.webContents.executeJavaScript('window.__sourceVideo.pause()');
  // Authored video sessions must survive a take to another slide that uses
  // the same source, even though both the slide and element identities change.
  const authoredSnapshot = (revisionId, slideId, elementId, sequenceId) => {
    const next = snapshot('audience', '#000000', revisionId);
    next.scene.slide.id = slideId;
    next.scene.nodes = [{
      id: elementId,
      element: {
        id: elementId, slideId, type: 'video', x: 0, y: 0, width: 1920, height: 1080,
        rotation: 0, opacity: 1, zIndex: 1, layer: 'content',
        payload: { src: videoUrl, autoplay: true, loop: true, muted: false, playbackRate: 1 },
      },
      visual: {
        visible: true, locked: false, flipX: false, flipY: false,
        fillEnabled: false, fillColor: '#00000000', strokeEnabled: false,
        strokeColor: '#00000000', strokeWidth: 0, strokePosition: 'center', borderRadius: 0,
        shadowEnabled: false, shadowColor: '#00000000', shadowBlur: 0,
        shadowOffsetX: 0, shadowOffsetY: 0,
      },
      isVideo: true,
    }];
    next.telemetry = { ...moving.telemetry, takeSessionId: 'gpu-authored-video', takeSequenceId: sequenceId, takeIssuedAtMs: Date.now() };
    return next;
  };
  const videoCountBeforeAuthored = await audienceWindow.webContents.executeJavaScript('window.__outputVideos.length');
  const authoredFirst = authoredSnapshot('integration-authored-video-first', 'gpu-authored-slide-first', 'authored-video-first', 2);
  output.publish(authoredFirst);
  const authoredReadyDeadline = Date.now() + 2500;
  let authoredVideoReady = false;
  while (Date.now() < authoredReadyDeadline && !authoredVideoReady) {
    authoredVideoReady = await audienceWindow.webContents.executeJavaScript(`(() => {
      const video = window.__outputVideos.slice(${videoCountBeforeAuthored}).find((candidate) =>
        candidate.src === ${JSON.stringify(videoUrl)} && candidate.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && !candidate.paused);
      if (!video) return false;
      window.__authoredVideoElement = video;
      return true;
    })()`);
    if (!authoredVideoReady) await delay(25);
  }
  assert.ok(authoredVideoReady, 'authored video must load and play on the first slide');
  const authoredNext = authoredSnapshot('integration-authored-video-next', 'gpu-authored-slide-next', 'authored-video-next', 3);
  const authoredBoundary = await audienceWindow.webContents.executeJavaScript(`(() => {
    const video = window.__authoredVideoElement;
    window.__authoredVideoSeeks = 0;
    video.addEventListener('seeked', () => window.__authoredVideoSeeks++);
    return {
      currentTime: video.currentTime, duration: video.duration, muted: video.muted, loop: video.loop,
      createdVideos: window.__outputVideos.length, browserTimeMs: performance.now(),
    };
  })()`);
  assert.ok(Number.isFinite(authoredBoundary.duration) && authoredBoundary.duration >= 2.5 && authoredBoundary.duration <= 3.5,
    'authored video fixture must decode as a three-second clip');
  let acceptedAuthoredTake = false;
  const removeAuthoredRelease = service.onFrameReleased((release) => {
    if (release.accepted && release.attemptId?.startsWith(`${authoredNext.revisionId}:`)) acceptedAuthoredTake = true;
  });
  output.publish(authoredNext);
  const acceptedDeadline = Date.now() + 2500;
  try {
    while (Date.now() < acceptedDeadline && !acceptedAuthoredTake) await delay(25);
  } finally { removeAuthoredRelease(); }
  assert.ok(acceptedAuthoredTake, 'a native frame must be accepted with the second authored take revision');
  await delay(600);
  const authoredContinuity = await audienceWindow.webContents.executeJavaScript(`(() => {
    const video = window.__authoredVideoElement;
    const duration = ${JSON.stringify(authoredBoundary.duration)};
    return {
      sameElement: window.__outputVideos.includes(video) && video.src === ${JSON.stringify(videoUrl)},
      createdVideos: window.__outputVideos.length - ${authoredBoundary.createdVideos},
      muted: video.muted, loop: video.loop,
      seeked: window.__authoredVideoSeeks,
      advancedModuloSeconds: (video.currentTime - ${authoredBoundary.currentTime} + duration) % duration,
      elapsedMs: performance.now() - ${authoredBoundary.browserTimeMs},
    };
  })()`);
  console.log('Authored video take measurements', JSON.stringify(authoredContinuity));
  assert.equal(authoredBoundary.muted, true, 'authored video on the first slide must be muted on NDI');
  assert.equal(authoredBoundary.loop, true, 'authored fixture video must loop');
  assert.equal(authoredContinuity.sameElement, true, 'the same authored HTMLVideoElement must survive the slide take');
  assert.equal(authoredContinuity.createdVideos, 0, 'the second slide must not replace the authored video element');
  assert.equal(authoredContinuity.muted, true, 'authored video must remain muted after the slide take');
  assert.equal(authoredContinuity.loop, true, 'authored video must remain loop-enabled after the slide take');
  assert.equal(authoredContinuity.seeked, 0, 'the authored video must not seek across the slide take');
  assert.ok(authoredContinuity.advancedModuloSeconds > 0.2 && authoredContinuity.advancedModuloSeconds < 2,
    'the same authored video must keep advancing across the slide take');
  const beforeRebuild = service.getDiagnostics().senders.stage.performance.framesCaptured;
  service.updateOutputConfig('stage', { senderName: 'GPU integration stage rebuilt' });
  await until(() => service.getDiagnostics().senders.stage?.senderName === 'GPU integration stage rebuilt' && (service.getDiagnostics().senders.stage?.performance.framesCaptured ?? 0) > beforeRebuild, 'static frame after sender rebuild');
  const lateTake = snapshot('stage', 'rgba(255,0,0,0.5)', 'integration-alpha');
  lateTake.telemetry = { captureDurationMs: 0, readbackDurationMs: 0, skippedCaptures: 0, framesDroppedBackpressure: 0, correctiveFrameRetries: 0, takeKind: 'take', takeReason: 'sequential', takeSessionId: 'gpu-integration', takeSequenceId: 1, takeIssuedAtMs: Date.now() };
  output.publish(lateTake);
  await until(() => service.getDiagnostics().senders.stage?.performance.pipeline.takeToNativeSend.count > 0, 'late take on a static scene');
  audienceWindow.webContents.forcefullyCrashRenderer();
  await until(() => !service.getDiagnostics().outputState.audience && service.getDiagnostics().senders.audience === null, 'crashed output becomes disabled');
  service.setOutputEnabled('audience', true);
  output.publish(snapshot('audience', '#ff0000', 'integration-recovered'));
  await until(() => (service.getDiagnostics().senders.audience?.performance.framesCaptured ?? 0) > 0 && (service.getDiagnostics().senders.audience?.performance.framesSent ?? 0) > 2, 'output recreation after renderer crash');
  const firstStop = output.stop(); assert.equal(output.stop(), firstStop, 'shutdown must await the same input leases');
  await firstStop;
  service.destroy();
  fs.rmSync(temporary, { recursive: true, force: true });
  console.log('Chromium GPU -> utility host -> native NDI integration passed');
}
app.whenReady().then(run).then(() => app.quit()).catch(async (error) => {
  console.error(error); await output?.stop(); service?.destroy(); app.exit(1);
});
setTimeout(() => { console.error('GPU integration deadline exceeded'); app.exit(2); }, 35000).unref();
