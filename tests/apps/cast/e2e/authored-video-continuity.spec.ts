import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { _electron, expect, test, type Page } from '@playwright/test';

const APP_ENTRY = path.resolve('apps/cast');
const requireFromCast = createRequire(path.join(APP_ENTRY, 'package.json'));

type VideoProbeRow = {
  id: number;
  src: string;
  currentTime: number;
  duration: number;
  paused: boolean;
  ended: boolean;
  muted: boolean;
  volume: number;
  loop: boolean;
  playbackRate: number;
  readyState: number;
  audioDecodedBytes: number | null;
  events: Array<{ type: string; time: number; observedAtMs: number }>;
};

type VideoClockSample = {
  id: number;
  src: string;
  currentTime: number;
  duration: number;
  paused: boolean;
  ended: boolean;
  muted: boolean;
  loop: boolean;
  playbackRate: number;
  seekingCount: number;
  seekingEvents: Array<{ time: number; observedAtMs: number }>;
};

type ClockProbe = { sampledAtMs: number; video: VideoClockSample | null };
type ClockPair = { program: ClockProbe; audience: ClockProbe; deltaSeconds: number; sampleSkewMs: number };

type NativeAudioRow = {
  marker: number;
  sampleRate: number;
  channels: number;
  samplesPerChannel: number;
  channelStrideBytes: number;
  leftRms: number;
  rightRms: number;
  leftPeak: number;
  rightPeak: number;
  leftFrequencyHz: number;
  rightFrequencyHz: number;
};

async function readNativeAudioReport(reportPath: string): Promise<NativeAudioRow[]> {
  try {
    const report = await readFile(reportPath, 'utf8');
    // Skip the final partial line if a read races the native writer's fclose.
    return report.split(/\r?\n/).slice(0, -1).filter(Boolean).map((line) => JSON.parse(line) as NativeAudioRow);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

function isNativeTone(row: NativeAudioRow, expectedFrequencyHz: number): boolean {
  return row.sampleRate === 48_000 && row.channels === 2 &&
    row.channelStrideBytes >= row.samplesPerChannel * Float32Array.BYTES_PER_ELEMENT &&
    row.leftRms > 0.003 && row.rightRms > 0.003 &&
    Math.abs(row.leftFrequencyHz - expectedFrequencyHz) < 90 &&
    Math.abs(row.rightFrequencyHz - expectedFrequencyHz) < 90;
}

function hasNativeAudio(row: NativeAudioRow): boolean {
  return row.leftRms > 0.003 || row.rightRms > 0.003;
}

function longestSilentRun(rows: NativeAudioRow[], expectedFrequencyHz: number): number {
  let currentRun = 0;
  let longestRun = 0;
  for (const row of rows) {
    currentRun = isNativeTone(row, expectedFrequencyHz) ? 0 : currentRun + 1;
    longestRun = Math.max(longestRun, currentRun);
  }
  return longestRun;
}

async function waitForNativeTone(reportPath: string, expectedFrequencyHz: number): Promise<NativeAudioRow[]> {
  let latestRows: NativeAudioRow[] = [];
  try {
    await expect.poll(async () => {
      latestRows = await readNativeAudioReport(reportPath);
      return latestRows.filter((row) => isNativeTone(row, expectedFrequencyHz)).length;
    }, { timeout: 12_000, message: `native NDI PCM should contain a ${expectedFrequencyHz} Hz stereo tone` }).toBeGreaterThan(3);
  } catch (error) {
    const diagnostic = JSON.stringify(latestRows.slice(-4));
    throw new Error(`${String(error)}\nMock audio report has ${latestRows.length} rows; final rows: ${diagnostic}`, { cause: error });
  }
  return latestRows;
}

function installAuthoredVideoProbe(): void {
  const probe = { nextId: 0, videos: [] as Array<{ id: number; element: HTMLVideoElement; events: Array<{ type: string; time: number; observedAtMs: number }> }> };
  const originalCreateElement = Document.prototype.createElement;
  Document.prototype.createElement = new Proxy(originalCreateElement, {
    apply(target, thisArg, args) {
      const element = Reflect.apply(target, thisArg, args) as Element;
      if (String(args[0]).toLowerCase() === 'video') {
        const video = element as unknown as HTMLVideoElement;
        const record = { id: ++probe.nextId, element: video, events: [] as Array<{ type: string; time: number; observedAtMs: number }> };
        for (const type of ['loadstart', 'loadeddata', 'play', 'playing', 'pause', 'seeking', 'seeked', 'ended', 'error']) {
          video.addEventListener(type, () => {
            record.events.push({ type, time: video.currentTime, observedAtMs: Date.now() });
            if (record.events.length > 40) record.events.shift();
          });
        }
        probe.videos.push(record);
      }
      return element;
    },
  });
  Object.defineProperty(window, '__castAuthoredVideoProbe', { value: probe, configurable: true });
}

type ElectronApp = Awaited<ReturnType<typeof _electron.launch>>;

function audienceOutputWindows(app: ElectronApp): Page[] {
  return app.windows().filter((page) => {
    try {
      const url = new URL(page.url());
      return url.searchParams.get('view') === 'ndi-output' && url.searchParams.get('output') === 'audience';
    } catch {
      return false;
    }
  });
}

async function waitForAudienceOutputWindow(app: ElectronApp): Promise<Page> {
  let outputPage: Page | undefined;
  await expect.poll(() => {
    outputPage = audienceOutputWindows(app)[0];
    return outputPage ? 1 : 0;
  }, { timeout: 12_000, message: 'the Audience offscreen BrowserWindow should load its renderer page' }).toBe(1);
  const page = outputPage!;
  await page.waitForLoadState('domcontentloaded');
  return page;
}

async function readClockProbe(page: Page, src: string, requireUnmuted: boolean): Promise<ClockProbe> {
  return page.evaluate(({ source, wantsUnmuted }) => {
    const probe = (window as unknown as {
      __castAuthoredVideoProbe: { videos: Array<{ id: number; element: HTMLVideoElement; events: Array<{ type: string; time: number; observedAtMs: number }> }> };
    }).__castAuthoredVideoProbe;
    const sampledAtMs = Date.now();
    const record = probe.videos.find(({ element }) => {
      const currentSrc = element.currentSrc || element.src;
      return currentSrc === source && !element.paused && !element.ended && element.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA
        && (!wantsUnmuted || !element.muted);
    });
    if (!record) return { sampledAtMs, video: null };
    const { element } = record;
    return {
      sampledAtMs,
      video: {
        id: record.id,
        src: element.currentSrc || element.src,
        currentTime: element.currentTime,
        duration: Number.isFinite(element.duration) ? element.duration : 0,
        paused: element.paused,
        ended: element.ended,
        muted: element.muted,
        loop: element.loop,
        playbackRate: element.playbackRate,
        seekingCount: record.events.filter((event) => event.type === 'seeking').length,
        seekingEvents: record.events.filter((event) => event.type === 'seeking').map(({ time, observedAtMs }) => ({ time, observedAtMs })),
      },
    };
  }, { source: src, wantsUnmuted: requireUnmuted });
}

function projectClockTime(sample: ClockProbe, targetAtMs: number): number | null {
  const video = sample.video;
  if (!video) return null;
  const elapsedSeconds = video.paused || video.ended ? 0 : Math.max(0, targetAtMs - sample.sampledAtMs) / 1000 * video.playbackRate;
  const target = video.currentTime + elapsedSeconds;
  if (video.duration > 0) return video.loop ? target % video.duration : Math.min(target, video.duration);
  return target;
}

async function readClockPair(programPage: Page, audiencePage: Page, src: string): Promise<ClockPair> {
  const [program, audience] = await Promise.all([
    readClockProbe(programPage, src, true),
    readClockProbe(audiencePage, src, false),
  ]);
  const sampleSkewMs = Math.abs(program.sampledAtMs - audience.sampledAtMs);
  const sampleTimeMs = Math.max(program.sampledAtMs, audience.sampledAtMs);
  const programTime = projectClockTime(program, sampleTimeMs);
  const audienceTime = projectClockTime(audience, sampleTimeMs);
  if (sampleSkewMs > 150 || programTime === null || audienceTime === null) {
    return { program, audience, deltaSeconds: Number.POSITIVE_INFINITY, sampleSkewMs };
  }
  const rawDelta = Math.abs(programTime - audienceTime);
  const duration = Math.min(program.video?.duration ?? 0, audience.video?.duration ?? 0);
  const loops = Boolean(program.video?.loop && audience.video?.loop && duration > 0);
  const deltaSeconds = loops ? Math.min(rawDelta, Math.max(0, duration - rawDelta)) : rawDelta;
  return { program, audience, deltaSeconds, sampleSkewMs };
}

async function waitForAudienceClockAlignment(programPage: Page, audiencePage: Page, src: string): Promise<ClockPair> {
  let latest: ClockPair | null = null;
  await expect.poll(async () => {
    latest = await readClockPair(programPage, audiencePage, src);
    return latest.deltaSeconds;
  }, { timeout: 8_000, message: 'the Audience decoder should be seeded within 150 ms of the Program clock' }).toBeLessThanOrEqual(0.15);
  return latest!;
}

function clockProgress(start: VideoClockSample, end: VideoClockSample | null): number {
  if (!end) return -1;
  const delta = end.currentTime - start.currentTime;
  if (!start.loop || start.duration <= 0) return delta;
  return (delta % start.duration + start.duration) % start.duration;
}

function describeClockPair(pair: ClockPair): string {
  const describe = (label: string, sample: ClockProbe) => {
    const video = sample.video;
    if (!video) return `${label}: no active decoder`;
    return `${label}: id=${video.id}, time=${video.currentTime.toFixed(3)}s/${video.duration.toFixed(3)}s, ` +
      `loop=${video.loop}, seeks=${JSON.stringify(video.seekingEvents)}`;
  };
  return `${describe('Program', pair.program)}; ${describe('Audience', pair.audience)}; ` +
    `alignment=${pair.deltaSeconds.toFixed(3)}s, sampleSkew=${pair.sampleSkewMs}ms`;
}

async function makeVideoFixture(page: Page, color: string): Promise<string> {
  return page.evaluate(async (baseColor) => {
    const canvas = document.createElement('canvas');
    canvas.width = 320;
    canvas.height = 180;
    const context = canvas.getContext('2d')!;
    const paint = (frame: number) => {
      context.fillStyle = baseColor;
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.fillStyle = frame % 2 === 0 ? '#ffffff' : '#111111';
      context.fillRect((frame * 17) % 280, 60, 40, 60);
      context.fillStyle = '#ffffff';
      context.font = '24px sans-serif';
      context.fillText(String(frame).padStart(2, '0'), 12, 32);
    };
    paint(0);

    const audioContext = new AudioContext();
    const audioDestination = audioContext.createMediaStreamDestination();
    const oscillator = audioContext.createOscillator();
    const gain = audioContext.createGain();
    gain.gain.value = 0.08;
    oscillator.frequency.value = baseColor === '#2868bb' ? 440 : 880;
    oscillator.connect(gain).connect(audioDestination);
    await audioContext.resume();
    oscillator.start();

    const stream = canvas.captureStream(15);
    for (const track of audioDestination.stream.getAudioTracks()) stream.addTrack(track);
    const mimeType = 'video/webm;codecs=vp8,opus';
    if (!MediaRecorder.isTypeSupported(mimeType)) {
      throw new Error(`The Electron renderer does not support ${mimeType}`);
    }
    const recorder = new MediaRecorder(stream, { mimeType });
    const chunks: BlobPart[] = [];
    recorder.ondataavailable = (event) => { if (event.data.size > 0) chunks.push(event.data); };
    const stopped = new Promise<void>((resolve) => { recorder.onstop = () => resolve(); });
    recorder.start(100);
    for (let frame = 1; frame <= 42; frame += 1) {
      paint(frame);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    recorder.stop();
    await stopped;
    oscillator.stop();
    stream.getTracks().forEach((track) => track.stop());
    await audioContext.close();

    const blob = new Blob(chunks, { type: mimeType });
    return new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(reader.error);
      reader.onload = () => resolve((reader.result as string).slice((reader.result as string).lastIndexOf(',') + 1));
      reader.readAsDataURL(blob);
    });
  }, color);
}

async function readVideoProbe(page: Page): Promise<VideoProbeRow[]> {
  return page.evaluate(() => {
    const probe = (window as unknown as {
      __castAuthoredVideoProbe: { videos: Array<{ id: number; element: HTMLVideoElement; events: Array<{ type: string; time: number; observedAtMs: number }> }> };
    }).__castAuthoredVideoProbe;
    return probe.videos.map(({ id, element, events }) => ({
      id,
      src: element.currentSrc || element.src,
      currentTime: element.currentTime,
      duration: Number.isFinite(element.duration) ? element.duration : 0,
      paused: element.paused,
      ended: element.ended,
      muted: element.muted,
      volume: element.volume,
      loop: element.loop,
      playbackRate: element.playbackRate,
      readyState: element.readyState,
      audioDecodedBytes: typeof (element as HTMLVideoElement & { webkitAudioDecodedByteCount?: number }).webkitAudioDecodedByteCount === 'number'
        ? (element as HTMLVideoElement & { webkitAudioDecodedByteCount: number }).webkitAudioDecodedByteCount
        : null,
      events: events.slice(),
    }));
  });
}

function activeVideos(videos: VideoProbeRow[], src: string): VideoProbeRow[] {
  // The main Program/Show player owns the clip's audible track; the other
  // rendered output/monitor surfaces decode muted copies of the same source.
  return videos.filter((video) => video.src === src && !video.muted && !video.paused && !video.ended && video.readyState >= 2);
}

async function waitForActiveVideo(page: Page, src: string): Promise<VideoProbeRow> {
  await expect.poll(async () => activeVideos(await readVideoProbe(page), src).length, { timeout: 12_000 }).toBe(1);
  return activeVideos(await readVideoProbe(page), src)[0];
}

async function seekVideoForTest(page: Page, id: number, currentTime: number): Promise<void> {
  await page.evaluate(async ({ videoId, targetTime }) => {
    const probe = (window as unknown as {
      __castAuthoredVideoProbe: { videos: Array<{ id: number; element: HTMLVideoElement }> };
    }).__castAuthoredVideoProbe;
    const video = probe.videos.find((entry) => entry.id === videoId)?.element;
    if (!video) throw new Error(`authored video probe ${videoId} is unavailable`);
    if (Math.abs(video.currentTime - targetTime) >= 0.01) {
      const seeked = new Promise<void>((resolve) => video.addEventListener('seeked', () => resolve(), { once: true }));
      video.currentTime = targetTime;
      await seeked;
    }
    if (video.paused) await video.play();
  }, { videoId: id, targetTime: currentTime });
}

async function chooseAndTakeSlide(page: Page, ordinal: number): Promise<void> {
  const grid = page.getByRole('grid', { name: 'Slides', exact: true });
  await grid.getByText(String(ordinal), { exact: true }).click();
  // Enter is the user-facing Take command. Selecting the slide also arms it in
  // Show mode, so the take is intentionally sent immediately after selection.
  await page.keyboard.press('Enter');
  const liveMarker = grid.getByText(String(ordinal), { exact: true })
    .locator('xpath=ancestor::div[@role="button"][1]')
    .locator('span.bg-brand-solid');
  await expect(liveMarker, `slide ${ordinal} should be marked live in the Show grid`).toBeVisible();
}

test('same-source authored video continues on the existing decoder across taken slides', async () => {
  test.setTimeout(120_000);
  const mockAudioEnabled = process.env.NDI_AUTHORED_AUDIO_MOCK === '1';
  const mockRuntimePath = process.env.CAST_NDI_RUNTIME_PATH;
  const workspace = await mkdtemp(path.join(await realpath(os.tmpdir()), 'lumacast-authored-video-continuity-'));
  const audioReportPath = path.join(workspace, 'ndi-audio-report.jsonl');
  const inheritedEnv = Object.fromEntries(
    Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined),
  );
  let app: Awaited<ReturnType<typeof _electron.launch>> | undefined;
  try {
    if (mockAudioEnabled) {
      expect(mockRuntimePath, 'the macOS runner must point Electron at the mock NDI runtime').toBeTruthy();
    }
    app = await _electron.launch({
      executablePath: process.env.ELECTRON_BINARY ?? requireFromCast('electron') as string,
      args: ['--autoplay-policy=no-user-gesture-required', APP_ENTRY, `--user-data-dir=${path.join(workspace, 'profile')}`],
      env: mockAudioEnabled ? {
        ...inheritedEnv,
        CAST_NDI_RUNTIME_PATH: mockRuntimePath!,
        NDI_MOCK_AUDIO_REPORT_PATH: audioReportPath,
      } : inheritedEnv,
    });
    const page = await app.firstWindow();
    await page.locator('[data-ui-region="app-toolbar"]').waitFor();
    // Instrument every renderer context before it navigates. The NDI output is
    // a hidden Electron BrowserWindow created only after Audience is enabled.
    await app.context().addInitScript(installAuthoredVideoProbe);
    await page.reload();
    await page.locator('[data-ui-region="app-toolbar"]').waitFor();
    // A trusted UI click unlocks the fixture AudioContext and exercises the
    // ordinary Show surface without turning on the other preview surfaces.
    await page.getByRole('group', { name: 'Application views' }).getByRole('button', { name: 'Show', exact: true }).click();

    const sourceA = path.join(workspace, 'same-source.webm');
    const sourceB = path.join(workspace, 'different-source.webm');
    const sourceABytes = Buffer.from(await makeVideoFixture(page, '#2868bb'), 'base64');
    const sourceBBytes = Buffer.from(await makeVideoFixture(page, '#a84e24'), 'base64');
    expect(sourceABytes.length, 'fixture contains a recorded clip').toBeGreaterThan(100);
    expect(sourceBBytes.equals(sourceABytes), 'fixture encodes distinct source media').toBe(false);
    await writeFile(sourceA, sourceABytes);
    await writeFile(sourceB, sourceBBytes);

    const fixture = await page.evaluate(async ({ sourceAPath, sourceBPath }) => {
      const { itemId } = await window.castApi.createItem({ type: 'presentation', title: 'Authored video continuity', themeId: null });
      await window.castApi.createSlide({ presentationId: itemId });
      await window.castApi.createSlide({ presentationId: itemId });
      await window.castApi.createSlide({ presentationId: itemId });
      await window.castApi.createSlide({ presentationId: itemId });
      await window.castApi.createMediaAsset({ type: 'video', name: 'Managed source A', src: sourceAPath });
      await window.castApi.createMediaAsset({ type: 'video', name: 'Managed source B', src: sourceBPath });
      const snapshot = await window.castApi.getSnapshot();
      const slides = snapshot.slides
        .filter((slide) => slide.presentationId === itemId)
        .sort((left, right) => left.order - right.order);
      const assetA = snapshot.mediaAssets.find((asset) => asset.name === 'Managed source A')!;
      const assetB = snapshot.mediaAssets.find((asset) => asset.name === 'Managed source B')!;
      for (const [slide, src, name] of [
        [slides[0], assetA.src, 'Authored source A / first take'],
        [slides[1], assetA.src, 'Authored source A / continuation'],
        [slides[2], assetB.src, 'Authored different source'],
        [slides[4], assetA.src, 'Authored source A / after rest'],
      ] as const) {
        await window.castApi.createElement({
          slideId: slide.id,
          type: 'video',
          x: 200,
          y: 120,
          width: 900,
          height: 506,
          payload: { src, fit: 'contain', name, autoplay: true, loop: src === assetA.src, muted: false, playbackRate: 1 },
        });
      }
      const after = await window.castApi.getSnapshot();
      const sameSourceElementIds = after.slideElements.flatMap((element) => {
        const payload = element.payload as { src?: string };
        return element.type === 'video' && payload.src === assetA.src ? [element.id] : [];
      });
      await window.castApi.createPlaylist('Video continuity playlist');
      const playlistSnapshot = await window.castApi.getSnapshot();
      const playlist = playlistSnapshot.playlists.find((entry) => entry.name === 'Video continuity playlist')!;
      await window.castApi.addItemToPlaylist(playlist.id, { type: 'presentation', id: itemId });
      return {
        itemId,
        slideIds: slides.map((slide) => slide.id),
        sourceA: assetA.src,
        sourceB: assetB.src,
        sameSourceElementIds,
      };
    }, { sourceAPath: sourceA, sourceBPath: sourceB });
    await page.reload();
    await page.locator('[data-ui-region="app-toolbar"]').waitFor();
    await page.getByRole('list', { name: 'Playlists', exact: true }).getByText('Video continuity playlist', { exact: true }).click();
    await page.getByText('Authored video continuity', { exact: true }).first().click();

    expect(fixture.sourceA).toMatch(/^cast-media:/);
    expect(fixture.sourceB).toMatch(/^cast-media:/);
    expect(fixture.sourceA).not.toBe(fixture.sourceB);
    expect(fixture.slideIds).toHaveLength(5);
    expect(fixture.sameSourceElementIds).toHaveLength(3);
    expect(new Set(fixture.sameSourceElementIds).size).toBe(3);

    const grid = page.getByRole('grid', { name: 'Slides', exact: true });
    await expect(grid.getByText('1', { exact: true })).toBeVisible();
    await expect(page.getByRole('tab', { name: 'Authored video continuity', exact: true })).toBeVisible();
    await chooseAndTakeSlide(page, 1);
    await waitForActiveVideo(page, fixture.sourceA);
    if (mockAudioEnabled) {
      const programVideo = activeVideos(await readVideoProbe(page), fixture.sourceA)[0];
      await seekVideoForTest(page, programVideo.id, 1.25);
    }
    await expect.poll(async () => activeVideos(await readVideoProbe(page), fixture.sourceA)[0]?.currentTime ?? 0, { timeout: 8_000 })
      .toBeGreaterThan(mockAudioEnabled ? 1.2 : 0.5);
    const first = activeVideos(await readVideoProbe(page), fixture.sourceA)[0];
    expect(first.muted, 'the authored clip should retain its unmuted audio track').toBe(false);
    if (first.audioDecodedBytes !== null) {
      expect(first.audioDecodedBytes, 'Chromium should be decoding the authored audio track').toBeGreaterThan(0);
    }
    const audienceOutput = page.locator('[data-output="audience"]');
    let audiencePage: Page | undefined;
    let clockBeforeTake: ClockPair | undefined;
    let audienceVideoId: number | undefined;
    if (mockAudioEnabled) {
      expect(first.currentTime, 'late Audience enable starts after Program has played for over one second').toBeGreaterThan(1);
      expect(first.currentTime, 'late Audience enable still occurs before two seconds of Program playback').toBeLessThan(2);
      await audienceOutput.click();
      await expect(audienceOutput, 'Audience output should be enabled through the ordinary UI').toHaveAttribute('aria-pressed', 'true');
      audiencePage = await waitForAudienceOutputWindow(app);
      await expect.poll(async () => (await readClockProbe(audiencePage!, fixture.sourceA, false)).video ? 1 : 0,
        { timeout: 12_000, message: 'the offscreen Audience BrowserWindow should create its own authored video decoder' })
        .toBe(1);
      const nativeAudio = await waitForNativeTone(audioReportPath, 440);
      expect(nativeAudio.at(-1)?.sampleRate).toBe(48_000);
      expect(nativeAudio.at(-1)?.channels).toBe(2);
      clockBeforeTake = await waitForAudienceClockAlignment(page, audiencePage, fixture.sourceA);
      expect(audienceOutputWindows(app)).toHaveLength(1);
      expect(clockBeforeTake.program.video?.id).toBe(first.id);
      expect(clockBeforeTake.program.video?.currentTime).toBeGreaterThan(1);
      expect(clockBeforeTake.audience.video?.currentTime).toBeGreaterThan(1);
    }
    const seekingBeforeTake = first.events.filter((event) => event.type === 'seeking').length;
    const audienceSeekingBeforeTake = clockBeforeTake?.audience.video?.seekingCount ?? 0;
    const audioRowsBeforeTake = mockAudioEnabled ? (await readNativeAudioReport(audioReportPath)).length : 0;

    await chooseAndTakeSlide(page, 2);
    await expect.poll(async () => activeVideos(await readVideoProbe(page), fixture.sourceA).length, { timeout: 12_000 }).toBe(1);
    let continued = activeVideos(await readVideoProbe(page), fixture.sourceA)[0];
    expect(continued.id, 'same-source consecutive take should keep the current playing decoder').toBe(first.id);
    await expect.poll(async () => activeVideos(await readVideoProbe(page), fixture.sourceA).find((video) => video.id === first.id)?.currentTime ?? -1,
      { timeout: 8_000, message: 'the existing decoder playhead should keep advancing after the take' }).toBeGreaterThan(first.currentTime + 0.2);
    continued = activeVideos(await readVideoProbe(page), fixture.sourceA)[0];
    expect(continued.events.filter((event) => event.type === 'seeking')).toHaveLength(seekingBeforeTake);
    expect(continued.muted, 'audio stays owned by the continuing video element').toBe(false);
    if (first.audioDecodedBytes !== null && continued.audioDecodedBytes !== null) {
      expect(continued.audioDecodedBytes, 'audio decoding should continue on the same video element').toBeGreaterThan(first.audioDecodedBytes);
    }
    if (mockAudioEnabled) {
      audienceVideoId = clockBeforeTake?.audience.video?.id;
      expect(audienceVideoId).toBeDefined();
      await expect.poll(async () => clockProgress(clockBeforeTake!.audience.video!,
        (await readClockProbe(audiencePage!, fixture.sourceA, false)).video),
      { timeout: 4_000, message: 'the existing Audience decoder should keep advancing after the same-source take' })
        .toBeGreaterThan(0.2);
      const clockAfterTake = await waitForAudienceClockAlignment(page, audiencePage!, fixture.sourceA);
      expect(clockAfterTake.program.video?.id, 'Program should keep its authored decoder after the take').toBe(first.id);
      expect(clockAfterTake.audience.video?.id, 'the same Audience decoder should keep playing after the take').toBe(audienceVideoId);
      expect(clockAfterTake.program.video?.seekingCount, 'the Program decoder should not seek on a same-source take')
        .toBe(clockBeforeTake?.program.video?.seekingCount);
      expect(clockAfterTake.audience.video?.seekingCount, 'the Audience decoder should not seek on a same-source take')
        .toBe(audienceSeekingBeforeTake);
    }
    await page.screenshot({ path: test.info().outputPath('authored-video-continuity.png') });
    if (mockAudioEnabled) {
      await expect.poll(async () => (await readNativeAudioReport(audioReportPath)).length,
        { timeout: 8_000, message: 'native PCM frames should continue after the same-source take' })
        .toBeGreaterThan(audioRowsBeforeTake + 12);
      const postTakeRows = (await readNativeAudioReport(audioReportPath)).slice(audioRowsBeforeTake);
      expect(postTakeRows.filter((row) => isNativeTone(row, 440)).length,
        'same-source take should keep sending the authored tone in planar stereo PCM').toBeGreaterThan(8);
      expect(longestSilentRun(postTakeRows, 440), 'same-source take should not interrupt the native PCM tone').toBeLessThanOrEqual(3);

      const editMode = page.getByRole('group', { name: 'Application views' }).getByRole('button', { name: 'Edit', exact: true });
      const audioRowsBeforeEdit = (await readNativeAudioReport(audioReportPath)).length;
      const videoBeforeEdit = activeVideos(await readVideoProbe(page), fixture.sourceA).find((video) => video.id === continued.id);
      expect(videoBeforeEdit, 'the same Program decoder should still own the authored clip before hiding Show').toBeDefined();
      const editStartTime = videoBeforeEdit?.currentTime ?? -1;
      await editMode.click();
      await expect(editMode).toHaveAttribute('aria-pressed', 'true');
      await expect(page.locator('[data-output="audience"]')).toHaveAttribute('aria-pressed', 'true');
      await expect.poll(async () => activeVideos(await readVideoProbe(page), fixture.sourceA)
        .find((video) => video.id === continued.id)?.currentTime ?? -1,
      { timeout: 8_000, message: 'the same authored decoder should keep advancing after the Show surface is hidden' })
        .toBeGreaterThan(editStartTime + 0.2);
      await expect.poll(async () => (await readNativeAudioReport(audioReportPath)).length,
        { timeout: 8_000, message: 'native PCM frames should continue with the Show surface hidden in Edit mode' })
        .toBeGreaterThan(audioRowsBeforeEdit + 8);
      const editModeRows = (await readNativeAudioReport(audioReportPath)).slice(audioRowsBeforeEdit);
      expect(editModeRows.filter((row) => isNativeTone(row, 440)).length,
        'Audience NDI should retain the authored tone while the app is in Edit mode').toBeGreaterThan(5);
      expect(longestSilentRun(editModeRows, 440), 'the hidden Show surface should not interrupt native PCM').toBeLessThanOrEqual(3);

      const editClockPair = await waitForAudienceClockAlignment(page, audiencePage!, fixture.sourceA);
      expect(editClockPair.program.video?.id).toBe(first.id);
      expect(editClockPair.audience.video?.id).toBe(audienceVideoId);
      expect(editClockPair.program.video?.seekingCount).toBe(clockBeforeTake?.program.video?.seekingCount);
      expect(editClockPair.audience.video?.seekingCount).toBe(audienceSeekingBeforeTake);

      // The short synthetic clip loops to keep the rest of the test deterministic.
      // Move both clocks away from the loop boundary before observing output
      // lifecycle behavior, then take the post-alignment seek counts as baseline.
      await seekVideoForTest(page, first.id, 1.25);
      const lifecycleBaseline = await waitForAudienceClockAlignment(page, audiencePage!, fixture.sourceA);
      expect(lifecycleBaseline.program.video?.currentTime).toBeGreaterThan(1);
      expect(lifecycleBaseline.program.video?.currentTime).toBeLessThan(2);
      expect(lifecycleBaseline.audience.video?.currentTime).toBeGreaterThan(1);
      expect(lifecycleBaseline.audience.video?.currentTime).toBeLessThan(2);
      const lifecycleProgramSeekCount = lifecycleBaseline.program.video!.seekingCount;
      const lifecycleAudienceSeekCount = lifecycleBaseline.audience.video!.seekingCount;

      const previousAudiencePage = audiencePage!;
      await audienceOutput.click();
      await expect(audienceOutput, 'Audience output should turn off through the ordinary UI').toHaveAttribute('aria-pressed', 'false');
      await expect.poll(() => audienceOutputWindows(app!).length,
        { timeout: 12_000, message: 'the disabled Audience output should remain identifiable as its offscreen BrowserWindow' }).toBe(1);
      expect(previousAudiencePage.isClosed(), 'the disabled output keeps its offscreen BrowserWindow alive').toBe(false);

      const programBeforeRestart = await readClockProbe(page, fixture.sourceA, true);
      expect(programBeforeRestart.video?.id).toBe(first.id);
      const programAtRestart = programBeforeRestart.video!;
      await expect.poll(async () => clockProgress(programAtRestart, (await readClockProbe(page, fixture.sourceA, true)).video),
        { timeout: 8_000, message: 'Program should keep playing while the Audience BrowserWindow is stopped' })
        .toBeGreaterThan(0.25);

      await audienceOutput.click();
      await expect(audienceOutput, 'Audience output should re-enable through the ordinary UI').toHaveAttribute('aria-pressed', 'true');
      audiencePage = await waitForAudienceOutputWindow(app);
      expect(audiencePage, 're-enable should resume the retained offscreen BrowserWindow').toBe(previousAudiencePage);
      await expect.poll(async () => (await readClockProbe(audiencePage!, fixture.sourceA, false)).video ? 1 : 0,
        { timeout: 12_000, message: 'the fresh Audience BrowserWindow should create its own decoder' }).toBe(1);
      const clockAfterRestart = await waitForAudienceClockAlignment(page, audiencePage, fixture.sourceA);
      expect(clockAfterRestart.program.video?.id).toBe(first.id);
      expect(clockAfterRestart.audience.video?.currentTime).toBeGreaterThan(1);
      expect(clockAfterRestart.program.video?.seekingCount,
        `Program should not seek during Audience off/on; ${describeClockPair(clockAfterRestart)}`)
        .toBe(lifecycleProgramSeekCount);
      expect(clockAfterRestart.audience.video?.seekingCount,
        `the retained Audience decoder should not seek during off/on; ${describeClockPair(clockAfterRestart)}`)
        .toBe(lifecycleAudienceSeekCount);
      const freshDecoder = clockAfterRestart.audience.video!;
      const freshDecoderSeekCount = freshDecoder.seekingCount;
      await page.waitForTimeout(350);
      const stableRestartClock = await readClockPair(page, audiencePage, fixture.sourceA);
      expect(stableRestartClock.deltaSeconds, 'the restarted Audience decoder should stay aligned to Program').toBeLessThanOrEqual(0.15);
      expect(stableRestartClock.audience.video?.id).toBe(freshDecoder.id);
      expect(stableRestartClock.audience.video?.seekingCount,
        `re-enable should not reseek the retained Audience decoder; ${describeClockPair(stableRestartClock)}`)
        .toBe(freshDecoderSeekCount);
      expect(clockProgress(freshDecoder, stableRestartClock.audience.video), 'the retained Audience decoder should advance without repeated seeks').toBeGreaterThan(0.2);

      const outputTimeOriginBeforeReload = await audiencePage.evaluate(() => performance.timeOrigin);
      await audiencePage.reload();
      const outputTimeOriginAfterReload = await audiencePage.evaluate(() => performance.timeOrigin);
      expect(outputTimeOriginAfterReload, 'reloading the offscreen BrowserWindow should create a fresh renderer document')
        .not.toBe(outputTimeOriginBeforeReload);
      await expect.poll(async () => (await readClockProbe(audiencePage!, fixture.sourceA, false)).video ? 1 : 0,
        { timeout: 12_000, message: 'the reloaded offscreen renderer should recreate its authored decoder' }).toBe(1);
      const clockAfterRendererReload = await waitForAudienceClockAlignment(page, audiencePage, fixture.sourceA);
      expect(clockAfterRendererReload.program.video?.id).toBe(first.id);
      expect(clockAfterRendererReload.audience.video?.currentTime).toBeGreaterThan(1);
      const reloadedDecoder = clockAfterRendererReload.audience.video!;
      const reloadedSeekCount = reloadedDecoder.seekingCount;
      await page.waitForTimeout(350);
      const stableReloadClock = await readClockPair(page, audiencePage, fixture.sourceA);
      expect(stableReloadClock.deltaSeconds, 'a fresh offscreen decoder should seed from the retained Program clock').toBeLessThanOrEqual(0.15);
      expect(stableReloadClock.audience.video?.seekingCount,
        `the reloaded renderer should not repeat its initial clock seek; ${describeClockPair(stableReloadClock)}`)
        .toBe(reloadedSeekCount);
      expect(clockProgress(reloadedDecoder, stableReloadClock.audience.video), 'the reloaded Audience decoder should advance without repeated seeks').toBeGreaterThan(0.2);
    }

    if (mockAudioEnabled) {
      await page.getByRole('group', { name: 'Application views' }).getByRole('button', { name: 'Show', exact: true }).click();
    }
    await chooseAndTakeSlide(page, 3);
    const different = await waitForActiveVideo(page, fixture.sourceB);
    expect(different.id).not.toBe(continued.id);
    expect(different.currentTime).toBeLessThan(0.75);
    expect(different.muted).toBe(false);

    const audioRowsBeforeBlank = mockAudioEnabled ? (await readNativeAudioReport(audioReportPath)).length : 0;
    await chooseAndTakeSlide(page, 4);
    await expect.poll(async () => activeVideos(await readVideoProbe(page), fixture.sourceB).length, { timeout: 8_000 }).toBe(0);
    if (mockAudioEnabled) {
      await expect.poll(async () => (await readNativeAudioReport(audioReportPath)).length,
        { timeout: 8_000, message: 'native PCM should continue reporting the blank Program output' })
        .toBeGreaterThan(audioRowsBeforeBlank + 12);
      const releasedRows = (await readNativeAudioReport(audioReportPath)).slice(audioRowsBeforeBlank + 4);
      expect(releasedRows.length).toBeGreaterThan(3);
      expect(releasedRows.some(hasNativeAudio), 'blank Program should release the authored clip audio').toBe(false);
    }

    await chooseAndTakeSlide(page, 5);
    const afterRest = await waitForActiveVideo(page, fixture.sourceA);
    expect(afterRest.id, 'returning to source A after a rest should acquire a fresh decoder').not.toBe(continued.id);
    expect(afterRest.currentTime).toBeLessThan(0.75);
    expect(afterRest.muted).toBe(false);
  } finally {
    try {
      await app?.close();
    } finally {
      if (mockAudioEnabled) {
        try {
          const audioReport = await readFile(audioReportPath);
          await writeFile(test.info().outputPath('native-ndi-audio-report.jsonl'), audioReport);
          await test.info().attach('native-ndi-audio-report', {
            body: audioReport,
            contentType: 'application/jsonl',
          });
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
            console.warn('Could not attach the mock NDI audio report', error);
          }
        }
      }
      await rm(workspace, { recursive: true, force: true });
    }
  }
});
