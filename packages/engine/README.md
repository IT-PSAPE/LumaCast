# @lumacast/engine

Authoritative NDI output runtime (host commands/events, service, diagnostics, config persistence) that runs in the Electron utility process.

- Entry: `src/index.ts`
- Depends on: `@lumacast/protocol`; loads `@lumacast/ndi-native` at runtime (not a package-graph dependency)
- Used by: `apps/cast`
