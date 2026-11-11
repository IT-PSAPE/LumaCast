# @lumacast/desktop

The only workspace package that imports `electron`: the shared app-window factory, window-chrome helpers, bounded JSON request reader for local HTTP control surfaces, and the shared renderer trust boundary (`createSecureWebPreferences`, `createNavigationPolicy`, `isTrustedRendererUrl`, `resolveDevServerOrigin`). Main-process only.

- Entry: `src/index.ts`
- Depends on: `@lumacast/kernel`
- Used by: every app's `main/`
