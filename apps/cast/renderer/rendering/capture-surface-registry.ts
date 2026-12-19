// Generic named-canvas-surface registry. A render surface (e.g. an editor's
// off-screen Konva stage) publishes the live <canvas> element backing it
// under a plain string key; any consumer that needs read access to that
// element reads the same key. The canvas feature still publishes its
// stage canvas here; the former NDI readback consumer was retired when output
// moved to its own GPU-backed renderer window.

const surfaces = new Map<string, HTMLCanvasElement | null>();

export function setCaptureSurface(key: string, canvas: HTMLCanvasElement | null): void {
  surfaces.set(key, canvas);
}

export function getCaptureSurface(key: string): HTMLCanvasElement | null {
  return surfaces.get(key) ?? null;
}
