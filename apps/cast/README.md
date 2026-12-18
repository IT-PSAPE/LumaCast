# LumaCast

Presentation and lyric editing, live playback, NDI outputs and automation.

## Develop

Run from the repository root.

```sh
npm run dev:cast
npm run ci -- --app cast --only unit
npm run typecheck --workspace apps/cast
```

Use a separate profile when working with real project data. Set
`LUMACAST_DOCUMENTS_DIR` to a scratch directory to keep session logs out of
your normal Documents folder. The CI launch check sets both paths.

```sh
npm run dev --workspace apps/cast -- --user-data-dir=/tmp/cast-profile
```

The assistant's saved key uses Electron safeStorage. On macOS, decrypting it
can prompt for Keychain access. A scratch profile avoids loading that key.

## Outputs

NDI requires the installed NDI runtime. Build the native addon with
`npm run build:ndi-native` when needed. See
[NDI native setup](../../packages/ndi-native/README.md).

Stream mode starts its host on first use and stores its data under
`<userData>/stream`. Packaging needs the verified Stream resources described in
[release setup](../../docs/release-setup.md).

See [keyboard shortcuts](../../docs/keyboard-shortcuts.md) and the
[architecture map](../../docs/ARCHITECTURE.md) for shared boundaries.
