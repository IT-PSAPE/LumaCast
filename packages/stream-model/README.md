# @lumacast/stream-model

Process-neutral Stream project, source and output types, IPC channels and
validation. `createStreamApi` builds the bridge exposed by the app's preload.

## Preload

Bundle this package into the sandboxed preload. Supply the Electron IPC
adapter, file-path resolver and platform to `createStreamApi`. Keep Electron,
Node and React imports out of the package.
