# @lumacast/stream-model

The LumaStream contract shared by its main process, preload and renderer: project, source and output types, IPC channel names, validators, the `StreamAPI` shape and `createStreamApi`. Pure TypeScript with no Node built-ins and no `electron` import, so it is safe in a sandboxed preload and a renderer.

## Public API (`src/index.ts`)

| Export | Purpose |
| --- | --- |
| `IPC_CHANNELS` and the `desktop-api` types (`StreamAPI`, project, scene, recording, output, provider shapes) | The typed `window.streamApi` surface and the channel names behind it. |
| `createStreamApi({ ipcRenderer, getPathForFile, platform, postWindowMessage? })` | Builds the `StreamAPI` object a preload exposes with `contextBridge`. `ipcRenderer` is a structural `StreamIpcRenderer` (invoke, send, on, removeListener); `getPathForFile` wraps `webUtils.getPathForFile`; `platform` is `process.platform`. It also registers the forwarder that posts the Zoom media `MessagePort` to the page as a `lumastream-main` window message. |
| `ApplicationAudioRelay` | Preload-side relay for application audio chunks. |
| `StreamIpcRenderer`, `StreamIpcEvent` | Structural subset of Electron's `ipcRenderer`, so this package never imports `electron`. |

```ts
// apps/stream/main/preload.ts
import { contextBridge, ipcRenderer, webUtils } from 'electron';
import { createStreamApi } from '@lumacast/stream-model';

contextBridge.exposeInMainWorld('streamApi', createStreamApi({
  ipcRenderer, getPathForFile: (file) => webUtils.getPathForFile(file), platform: process.platform,
}));
```

## Invariants

- No Node built-ins and no `electron`: the sandboxed preload may only `require` Electron's own modules, so an app must bundle this package into its preload (electron-vite: `externalizeDepsPlugin({ exclude })` plus a `resolve.alias`) and never leave it as a runtime `require`.
- Apps and sibling packages import only from `@lumacast/stream-model`.

## Depends on / used by

Depends on nothing. Used by `@lumacast/stream-studio`, `@lumacast/stream-host` and `apps/stream`.

Tests: `tests/packages/stream-model/`.
