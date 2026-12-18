# @lumacast/photo-imaging

Node-side photo inspection, rendering, RAW decoding, auto-tone analysis and the
render worker pool. The renderer accesses processing through its app's IPC
bridge.

## Portable package check

```sh
npm run verify:portable --workspace @lumacast/photo-imaging
```

The check packs imaging and its model companion, installs them offline from the
local npm cache, exercises raster and RAW processing, and checks NodeNext types.
Append `-- --pack-destination <directory>` to retain the tarballs and consumer.

## Consumer requirements

Node.js 22.18 or newer, Sharp's platform binary and the LibRaw WASM file are
required. Keep `worker.js` and `raw-decoder.mjs` beside `index.js` in the
portable build. The `./raw-decoder.mjs` export supports alternate bundle layouts.

The calibrated Lensfun profiles are distributed under CC BY-SA 3.0. See
[third-party notices](THIRD_PARTY_NOTICES.md).
