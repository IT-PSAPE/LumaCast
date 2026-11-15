# LumaChord architecture

Per-app architecture for `apps/chord`. Shared layering rules are in [../ARCHITECTURE.md](../ARCHITECTURE.md).


LumaChord (`apps/chord`) turns an audio track and timed lyric cues into a
finished video (ADR-0045). Its layers:

- **`@lumacast/markers`** (`packages/markers`) holds the timed-cue codecs shared
  with LumaCast: the suite CSV (`order,timestamp,text`), LRC, and SRT, plus
  format detection. LumaCast's audio-sync editor exports its markers through
  it; LumaChord imports and exports through it. Kernel only, no Node builtins.
- **The project** (`apps/chord/shared/project.ts`, validated by
  `project-schema.ts`) is a JSON `.lumachord` document: composition size and
  frame rate, audio and background media references, one universal theme
  (text style, box, transition), and cues that inherit the theme unless
  detached with an override. Text style and rich-text runs are the
  composition types, so `@lumacast/canvas` renders a cue directly. The pure
  cue model (`cue-model.ts`: end resolution, active cue lookup, move, trim,
  split, snapping, transition easing) and the theme presets live beside it and
  are shared by the renderer, the export engine, and main.
- **Main** owns files and dialogs (`project-io.ts`, recent projects), the
  native menu that pushes `MenuCommand`s to the renderer, the
  `lumachord://file/<path>` media scheme served with Range support for
  admitted paths only (`media-scheme.ts`), and the export file sink that
  writes encoder chunks at byte offsets (`export-sink.ts`). Exports stage in a
  sibling temporary file and replace the destination only after complete
  writes, sync, and close; cancellation preserves the prior destination. The renderer
  reaches it only through the typed `window.lumachord` bridge
  (`shared/desktop-api.ts`); every IPC handler validates its sender frame and
  arguments. `File > Collect Media…` asks main to revalidate admitted source
  files, stream them into a new folder, and publish a snapshot project file
  last. The v2 copy stores relative references to its own media. The per-window
  portable-copy registry
  reports byte progress, cancels, and drains with export work before window
  retirement (ADR-0142).
- **The renderer** owns the document, undo history, dirty state, selection,
  playback, and the timeline view in one store (`renderer/store`). The
  playback clock is the audio element; the preview canvas builds a
  `RenderNode` for the active cue and draws it with `SceneNodeText` over the
  background. The timeline feature implements the transport, ruler, waveform
  track, lyric clips with drag, trim, snap, split, marquee, zoom, and
  tap-to-mark; the inspector edits the theme or a selected cue.
  Document instances have separate async lifetimes even when they share a
  project ID. Saves serialize invocation snapshots, reuse a preceding saved
  destination, and preserve later edits or a replaced document. Media URLs
  follow project changes and undo/redo independently for audio and background;
  stale lookups cannot replace a newer source or imported URL. Main serializes
  recent-project reads, pruning, and writes on one recoverable queue.
  Imports capture the loaded-document session before picker/admission and
  retain the latest accepted action/file order independently for audio,
  background, and lyrics. Document replacement or a newer accepted selection
  cancels stale probes/prompts; ordinary edits retain ownership. Append reads
  current cues when accepted, and replaced confirmations settle as dismissed.
- **Document navigation** belongs to the shell coordinator. New, Open, recent
  files, and OS-open paths share one pending action and live-document
  Save/Discard/Cancel protection. Main sends path intents, leaving document
  reads and replacement under that owner. Close waits for renderer readiness
  and consent, retires that window's export registry, then replays native close.
  A final synchronous check of the exact document revision and session vetoes
  edits or replacement during the asynchronous drain. The cached native dirty
  mirror is not close authority; a veto restores an editable window and a fresh
  registry after the prior registry drains (ADR-0045).
- **Export** (`renderer/features/export`) renders every frame through the same
  Konva stage at the export size, encodes with WebCodecs via mediabunny, muxes
  the decoded audio, and streams MP4/MOV/WebM/MKV (or M4A/MP3/WAV, or a PNG
  frame) to main's sink. Background video is decoded frame-accurately for
  export. Codec choice degrades to what the platform can encode, with bundled
  AAC and MP3 software encoders as the floor. Export requests own their API and
  document session through setup, progress, cancellation, and publication;
  superseded jobs cannot update a successor. Timestamp-interleaved audio/video
  and awaited track completion preserve unequal tails without padding or
  trimming audio. Audio and background-video reads use 8 MiB range caches.
  Background video retains
  two consumer samples and two alternating canvases, with a 128 MiB canvas
  budget; browser and decoder allocations are separate. Unresolvable timestamp
  precision fails explicitly. The pinned MediaBunny lifecycle patch and its
  verified ESM/source-notice build contract are documented in ADR-0123.
