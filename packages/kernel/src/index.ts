// Public entry point for @lumacast/kernel. Kernel is the base of the package
// graph: every other package may depend on it, and it depends on nothing — no
// Electron, React, or app code. It holds the primitives that have no better
// home: Id/createId/nowIso, used by libraries, automations, cues and every other
// entity with nothing to do with the visual document (so they cannot live in
// composition without forcing each new package to depend on it just to mint
// an id), and the window-chrome constants shared by main and renderer
// processes. See docs/architecture for the full package map.
export type { Id } from './id';
export { createId } from './id';
export { formatRelativeAge, nowIso } from './time';
export { formatBytes } from './bytes';
export * from './window-chrome';
