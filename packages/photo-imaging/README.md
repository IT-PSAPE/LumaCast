# @lumacast/photo-imaging

Node-side photo inspection, rendering, RAW decoding, auto-tone analysis, and
the render worker pool. It uses `@lumacast/photo-model` for recipe and image
types. The renderer process should call image work through its app's IPC
contract; this package is for Node processes and Node workers.

## Portable package check

Run `npm run verify:portable --workspace @lumacast/photo-imaging` to build
compiled Node ESM artifacts, pack imaging and its model companion, install both
offline into an isolated consumer, exercise raster and RAW inspection/render,
and check strict NodeNext declarations. The RAW smoke uses the deterministic
synthetic DNG fixture shared with the photo-library RAW integration test. It
resolves third-party packages from the root lockfile and local npm cache, so it
checks offline installation with a warm cache, not a cold-cache install.

Append `-- --pack-destination <directory>` to retain both package tarballs and
a runnable consumer proof directory. The generated artifacts are local npm
packages; they are not published.

## Consumer requirements

The portable package targets Node.js 22.18 or newer and depends on Sharp's
platform-specific binary package plus `libraw-wasm` and its physical WASM file.
Keep `worker.js` and `raw-decoder.mjs` beside `index.js`; the default
`RenderPool` and RAW decoder resolve those package-owned workers there. The
`./raw-decoder.mjs` export is available to app bundlers that need to copy the
decoder into a different resource layout.

The calibrated Lensfun profile subset is distributed under CC BY-SA 3.0; see
[`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md).
