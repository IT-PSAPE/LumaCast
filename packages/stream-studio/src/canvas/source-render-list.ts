import { getSourceRuntimeId } from '../source/source-runtime';
import type { StreamSource } from '@lumacast/stream-model';

function isAudioOnly(source: StreamSource): boolean {
  return source.kind === 'microphone' || source.kind === 'desktop-audio' || source.kind === 'application-audio'
    || (source.kind === 'media' && source.mediaKind === 'audio');
}

/** Flattens visible group contents in stacking order. */
export function getRenderableSources(sources: readonly StreamSource[]): StreamSource[] {
  const rendered: StreamSource[] = [];
  const visit = (items: readonly StreamSource[]) => {
    for (const source of items) {
      if (!source.visible) continue;
      if (source.kind === 'group') {
        visit(source.children ?? []);
      } else if (!isAudioOnly(source)) rendered.push(source);
    }
  };
  visit(sources);
  return rendered;
}

interface RenderEntry {
  source: StreamSource;
  runtimeSourceId: string;
  filter: string;
}

function prepareSource(source: StreamSource): RenderEntry {
  const { filters } = source;
  // Even neutral CSS filters can force a video readback. Omit them from the drawing path.
  const operations: string[] = [];
  if (filters) {
    if ((filters.brightness ?? 100) !== 100) operations.push(`brightness(${filters.brightness}%)`);
    if ((filters.contrast ?? 100) !== 100) operations.push(`contrast(${filters.contrast}%)`);
    if ((filters.saturation ?? 100) !== 100) operations.push(`saturate(${filters.saturation}%)`);
    if (filters.blur) operations.push(`blur(${filters.blur}px)`);
  }
  return { source, runtimeSourceId: getSourceRuntimeId(source), filter: operations.join(' ') || 'none' };
}

// Scene edits replace these arrays. Share the plan between monitors, thumbnails and output canvases,
// but resolve mutable video/image elements and playback state on every frame.
const plans = new WeakMap<readonly StreamSource[], readonly RenderEntry[]>();
export function sourceRenderList(sources: readonly StreamSource[]): readonly RenderEntry[] {
  let entries = plans.get(sources);
  if (!entries) {
    entries = getRenderableSources(sources).map(prepareSource);
    plans.set(sources, entries);
  }
  return entries;
}
