import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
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
  readyState: number;
  audioDecodedBytes: number | null;
  events: Array<{ type: string; time: number }>;
};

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
      __castAuthoredVideoProbe: { videos: Array<{ id: number; element: HTMLVideoElement; events: Array<{ type: string; time: number }> }> };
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
  const workspace = await mkdtemp(path.join(await realpath(os.tmpdir()), 'lumacast-authored-video-continuity-'));
  let app: Awaited<ReturnType<typeof _electron.launch>> | undefined;
  try {
    app = await _electron.launch({
      executablePath: process.env.ELECTRON_BINARY ?? requireFromCast('electron') as string,
      args: ['--autoplay-policy=no-user-gesture-required', APP_ENTRY, `--user-data-dir=${path.join(workspace, 'profile')}`],
    });
    const page = await app.firstWindow();
    await page.locator('[data-ui-region="app-toolbar"]').waitFor();

    await page.addInitScript(() => {
      const probe = { nextId: 0, videos: [] as Array<{ id: number; element: HTMLVideoElement; events: Array<{ type: string; time: number }> }> };
      const originalCreateElement = Document.prototype.createElement;
      Document.prototype.createElement = new Proxy(originalCreateElement, {
        apply(target, thisArg, args) {
          const element = Reflect.apply(target, thisArg, args) as Element;
          if (String(args[0]).toLowerCase() === 'video') {
            const video = element as unknown as HTMLVideoElement;
            const record = { id: ++probe.nextId, element: video, events: [] as Array<{ type: string; time: number }> };
            for (const type of ['loadstart', 'loadeddata', 'play', 'playing', 'pause', 'seeking', 'seeked', 'ended', 'error']) {
              video.addEventListener(type, () => {
                record.events.push({ type, time: video.currentTime });
                if (record.events.length > 40) record.events.shift();
              });
            }
            probe.videos.push(record);
          }
          return element;
        }
      });
      Object.defineProperty(window, '__castAuthoredVideoProbe', { value: probe, configurable: true });
    });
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
          payload: { src, fit: 'contain', name, autoplay: true, loop: false, muted: false, playbackRate: 1 },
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
    await expect.poll(async () => activeVideos(await readVideoProbe(page), fixture.sourceA)[0]?.currentTime ?? 0, { timeout: 8_000 }).toBeGreaterThan(0.5);
    const first = activeVideos(await readVideoProbe(page), fixture.sourceA)[0];
    expect(first.muted, 'the authored clip should retain its unmuted audio track').toBe(false);
    if (first.audioDecodedBytes !== null) {
      expect(first.audioDecodedBytes, 'Chromium should be decoding the authored audio track').toBeGreaterThan(0);
    }
    const seekingBeforeTake = first.events.filter((event) => event.type === 'seeking').length;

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
    await page.screenshot({ path: test.info().outputPath('authored-video-continuity.png') });

    await chooseAndTakeSlide(page, 3);
    const different = await waitForActiveVideo(page, fixture.sourceB);
    expect(different.id).not.toBe(continued.id);
    expect(different.currentTime).toBeLessThan(0.75);
    expect(different.muted).toBe(false);

    await chooseAndTakeSlide(page, 4);
    await expect.poll(async () => activeVideos(await readVideoProbe(page), fixture.sourceB).length, { timeout: 8_000 }).toBe(0);

    await chooseAndTakeSlide(page, 5);
    const afterRest = await waitForActiveVideo(page, fixture.sourceA);
    expect(afterRest.id, 'returning to source A after a rest should acquire a fresh decoder').not.toBe(continued.id);
    expect(afterRest.currentTime).toBeLessThan(0.75);
    expect(afterRest.muted).toBe(false);
  } finally {
    try {
      await app?.close();
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  }
});
