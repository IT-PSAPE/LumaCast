# @lumacast/desktop

Main-process Electron shell shared by every app: the secure window, its navigation policy, renderer crash recovery, and bounded JSON request reading. This is the only package (with the app mains) allowed to import `electron`.

## Public API (`src/index.ts`)

| Export | Purpose |
| --- | --- |
| `createAppWindow(options)` | Creates a `BrowserWindow` with the shared security posture, navigation confinement and external-URL allow-list, crash recovery prompt, and a shown-on-ready fallback timer. |
| `createSecureWebPreferences`, `createNavigationPolicy`, `isTrustedRendererUrl`, `resolveDevServerOrigin`, `describeUrlSchemeForLogging` | The posture and trust decisions behind it. `sandbox: true`, `contextIsolation: true`, `nodeIntegration: false` and `webSecurity: true` are fixed at the type level (`SecureWebPreferences`); a caller cannot pass an unsafe override. Called with no argument it returns the same posture without a `preload` key, for popups and offscreen windows. |
| `windowChromeOptions`, `applyTitleBarOverlay`, `OVERLAY_COLORS` | Custom title-bar chrome options per platform; sizes come from `@lumacast/kernel`. |
| `createRendererRecovery`, `decideRendererRecovery`, `isRendererCrashReason` | Reload or quit decisions after `render-process-gone` or a hang, with a crash-loop window so a failing renderer does not reload forever. |
| `createSystemFiguresReader({ app, diskPath? })` | One reader for the app's CPU and memory across all processes (same meaning as LumaStream's runtime stats) and the free space of an optional volume. `app` is injected, so the module imports no Electron. |
| `assertJsonRequestBudget`, `readBoundedJsonRequest`, `JsonRequestLimitError` | Size-capped JSON reads for local HTTP endpoints (agent and MCP surfaces). |

```ts
import { createAppWindow } from '@lumacast/desktop';

const window = createAppWindow({ /* preload path, renderer URL, chrome theme */ });
```

## Invariants

- No app builds its own `BrowserWindow` web preferences: go through `createSecureWebPreferences` so the type-level pins apply.
- Navigation and `window.open` are confined to trusted renderer URLs; everything else goes to the external allow-list or is denied (ADR-0007).
- Never import this package from a renderer or from `ui`/`canvas`: the architecture checker bans it.

## Depends on / used by

Depends on `@lumacast/kernel`. Used by the main process of all six apps.

Tests: `tests/packages/desktop/`.
