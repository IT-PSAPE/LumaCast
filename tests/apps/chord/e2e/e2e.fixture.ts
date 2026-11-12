// Runs inside the headless Electron window the e2e script opens: exports a
// short lyric video through the real export engine (Konva frame renderer ->
// mediabunny CanvasSource -> MP4 muxer) and hands the bytes back to the
// script. The script, not this page, validates the file.
import { ALL_FORMATS, BlobSource, Input, VideoSampleSink } from 'mediabunny';
import { runExport } from '../../../../apps/chord/renderer/features/export/export-engine';
import type { ChordComposition } from '../../../../apps/chord/shared/project';
import { createEmptyProject } from '../../../../apps/chord/shared/project-schema';
import { scaleThemeToComposition } from '../../../../apps/chord/shared/theme-presets';

declare global {
  interface Window {
    __chordE2E?: { ok: true; base64: string; bytes: number; progress: number[]; litPixels: number } | { ok: false; error: string };
  }
}

const WIDTH = 320;
const HEIGHT = 180;
const FPS = 24;
export const DURATION_MS = 1000;

async function main(): Promise<void> {
  const project = createEmptyProject('2026-01-01T00:00:00.000Z', 'e2e');
  // Scale the theme with the frame, as the Composition control does, or the text box would sit off-canvas.
  const composition: ChordComposition = { width: WIDTH, height: HEIGHT, fps: FPS };
  project.theme = scaleThemeToComposition(project.theme, project.composition, composition);
  project.composition = composition;
  // No fade, so the first frame shows the text at full strength.
  project.cues = [
    { id: 'one', startMs: 0, endMs: 500, text: 'LumaChord', override: null },
    { id: 'two', startMs: 500, endMs: DURATION_MS, text: 'End to end', override: null },
  ];

  const chunks: { position: number; bytes: Uint8Array }[] = [];
  const progress: number[] = [];
  await runExport({
    project,
    settings: { kind: 'video', container: 'mp4', videoCodec: 'avc', audioCodec: 'aac', includeAudio: false, width: WIDTH, height: HEIGHT, fps: FPS, quality: 'low' },
    audioUrl: null,
    backgroundUrl: null,
    sink: { write: async (position, bytes) => { chunks.push({ position, bytes: bytes.slice() }); } },
    signal: new AbortController().signal,
    onProgress: (event) => { progress.push(event.percent); },
  });

  const length = Math.max(0, ...chunks.map((chunk) => chunk.position + chunk.bytes.length));
  const bytes = new Uint8Array(length);
  for (const chunk of chunks) bytes.set(chunk.bytes, chunk.position);

  // A decoded frame must actually contain the cue text (white on black), not a blank canvas.
  const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(new Blob([bytes])) });
  let litPixels = 0;
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track) throw new Error('The exported file has no video track.');
    const surface = document.createElement('canvas');
    surface.width = WIDTH;
    surface.height = HEIGHT;
    const context = surface.getContext('2d', { willReadFrequently: true });
    if (!context) throw new Error('No 2D context for the frame check.');
    // Cue "one" is on screen for the first half second; sample a frame inside it.
    let index = 0;
    for await (const sample of new VideoSampleSink(track).samples()) {
      if (index++ < 6) {
        sample.close();
        continue;
      }
      sample.draw(context, 0, 0, WIDTH, HEIGHT);
      sample.close();
      break;
    }
    const { data } = context.getImageData(0, 0, WIDTH, HEIGHT);
    for (let i = 0; i < data.length; i += 4) if (Math.max(data[i]!, data[i + 1]!, data[i + 2]!) > 150) litPixels++;
  } finally {
    input.dispose();
  }

  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 0x8000) binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  window.__chordE2E = { ok: true, base64: btoa(binary), bytes: bytes.length, progress, litPixels };
}

main().catch((error: unknown) => {
  window.__chordE2E = { ok: false, error: error instanceof Error ? `${error.message}\n${error.stack ?? ''}` : String(error) };
});
