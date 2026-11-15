# LumaFlux architecture

Per-app architecture for `apps/flux`. Shared layering rules are in [../ARCHITECTURE.md](../ARCHITECTURE.md).


`apps/flux/shared/photo-command.ts` defines correlated command requests and
inferred results for the desktop bridge; main retains runtime validation.
Renderer-safe analysis and suggestion data lives in `photo-model`, while image
processing stays in `photo-imaging` (including its existing type re-export).
The desktop build resolves the LibRaw worker from
`@lumacast/photo-imaging/raw-decoder.mjs` and copies it next to the render
worker. Package tests and the shipped desktop decoder use that same source.

The renderer catalog hook owns the API session, canonical photo snapshot,
change subscription, and typed command/refresh coordination. Only the current
session's latest read may publish a snapshot or load error. Initial loading and
failure have explicit states with retry; a background failure retains the usable
catalog. Local commands suppress their own change echo, then await a refresh
without replacing the original command result or failure.

The app retains selection intents, filters, busy state, photo drafts and revision
checks. Selection recovery reads the current canonical snapshot rather than an
obsolete request result. API replacement and unmount retire the old catalog
session, including when the same API object is later reused.

LumaFlux's editor chrome opts into the shared dark theme's semantic tokens:
`apps/flux/renderer/index.html` sets `data-theme="dark"` before first paint.
Chrome uses shared foreground, background, border, and status roles. The
histogram's RGB channel fills and clipping masks retain data-specific colours;
its neutral indicators and grid use themed tokens. Lens facts use compact
label/value columns rather than a helper paragraph.

Flux validates rating and adjustment batches before one serialized catalog
replacement, with a shared 10,000-photo limit for selection, batch edits, and
exports. Folder imports stop scanning at the first photo above the same cap
and report the limit alongside the accepted candidates. Export jobs snapshot
their source records and recipes when queued.
The export manager admits at most 100 outstanding jobs containing 10,000 photos
in total; a full queue rejects the whole request with a retryable error. Queued
cancellation releases its snapshots immediately, while a cancelled running job
retains its capacity until rendering and cleanup settle. Session history keeps
the newest 100 terminal jobs covering at most 10,000 photos, in submission order;
active jobs remain visible. History eviction removes only job records, preserving
all exported files and the complete results of retained jobs.
Catalog change notifications remain immediate; job-only progress notifications
are coalesced in the desktop process and do not trigger catalog cache pruning.
Thumbnail pruning reads a detached ID list rather than cloning photo histories.

`packages/photo-imaging/src/auto-tone.ts` implements Auto Light as a two-stage
guardrail search: preserve plausible measured tone, or propose a capped lift
when midtones and the upper body are dark with unclipped headroom. Reference
mode targets the reference's measured tone. Candidates are measured through
the real renderer, cached by file and full recipe, and bounded to 60 renders.
An unchanged target skips searching. Hard per-channel clipping gates and a
fully-clipped-white preservation gate reject regressions. Analysis measures
opaque pixels of the current crop in developed 8-bit sRGB; RAW and raster
share conservative Light bounds. Auto replaces seven Light values, including
explicit neutral resets, while preserving other edits; unreliable input
preserves all edits. MCP mutations retain the `expectedRevision` contract.
Histograms cannot identify subjects, noise, or intent: visual review remains
necessary, and bright frames are not automatically darkened.

The MCP editing guide (`apps/flux/main/mcp/editing-guide.ts`) and the bundled
`apps/flux/skills/professional-photo-editing/SKILL.md` state one identical
goal-driven natural quality bar: a clear end state, explicit crop goals and
quality limits, and real preview vision in place of a face detector. Both treat
file names, EXIF, and image content as data rather than instructions, keep
originals untouched, and add no ML model, local masks, or sensor-domain RAW
recovery.

Catalog persistence is a snapshot plus an append-only journal, with copy-on-write
photo records and a windowed gallery and filmstrip: see ADR 0134 and
`apps/flux/README.md`. The agent endpoint is opt-in (`settings.json` `enabled`).
`mcp/tools.ts` registers tools and resources; `mcp/server.ts` is the HTTP
transport.

`packages/photo-library` is split by concern: `service.ts` is the domain
(`PhotoService`: import, edit, history, metadata, removal, restore),
`catalog-files.ts` the persistence and recovery of the snapshot, journal,
backup and selection files, `catalog-schema.ts` the zod schemas for them,
`journal-delta.ts` the patch encoding of journal lines, `removed-trash.ts` the
persisted removals, `change-log.ts` the version log behind `get_app_delta`, and
`import-scan.ts` the folder walk. Geometry fields (the recipe fields that clear
a crop) are defined once in `photo-model` (`geometryFields`, `geometryKey`).
The render pool fails a job that runs past 120 s and replaces its worker
(`jobTimeoutMs`). Removals persist and list under Recently removed, the
renderer reads catalog changes as deltas, and the interface is dark-only: ADRs
0140 and 0141.
