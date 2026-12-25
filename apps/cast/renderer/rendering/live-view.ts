import type { BindingValue, RenderScene } from '@lumacast/composition';

// What is on air at one moment. Whoever knows it registers here, the way the
// off-screen renderer does in slide-render.ts, so that asking needs no React.

export interface LiveScreen {
  scene: RenderScene;
  binding: BindingValue;
}

export interface LiveView {
  program: LiveScreen;
  stage: LiveScreen;
  outputs: object[];
}

interface LiveViewSource {
  ask: (answer: LiveViewAnswer) => void;
  /** Whether a video is on Program, playing or not, or Stream is on. */
  isVideoLive: () => boolean;
}

export type LiveViewAnswer = (view: LiveView) => void;

let source: LiveViewSource | null = null;

export function registerLiveView(own: LiveViewSource): () => void {
  source = own;
  return () => { if (source === own) source = null; };
}

/** `null` when nothing is mounted that can read it. */
export function readLiveView(): Promise<LiveView | null> {
  return new Promise((resolve) => { if (source) source.ask(resolve); else resolve(null); });
}

export function isVideoLive(): boolean {
  return source?.isVideoLive() ?? false;
}
