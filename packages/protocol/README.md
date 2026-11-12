# @lumacast/protocol

The wire-level contract layer between main, renderer, persistence and agents: IPC types, runtime codecs for every trust boundary, the deck-bundle and project-backup formats, NDI observability shapes, and the agent action schemas.

## Public API (`src/index.ts`)

| Area | Files | Contents |
| --- | --- | --- |
| IPC contract | `ipc.ts`, `rpc-inputs.ts`, `rpc-results.ts`, `snapshot-patch.ts` | The canonical `MainApi` surface, input and result shapes, `AppSnapshot` and the diffed `SnapshotPatch` the renderer applies. |
| Codecs | `codec-core.ts`, `codecs.ts` (barrel) and `codecs-*.ts` by domain, `decoder.ts` | Hand-written validators that return typed values or throw `CodecError` with boundary, operation and field path. `decoders` (`decoder.ts`) are typed combinators: the static type is derived from the decoder instead of asserted (ADR-0136). |
| Bundles and backups | `deck-bundle-manifest.ts`, `deck-bundles.ts`, `project-backup.ts`, `project-backup-specs.ts`, `-validation.ts`, `-legacy.ts` | `.cst` bundle manifest (current and legacy versions) and full-project backup envelope with column-spec validation that runs before any restore touches the database. |
| NDI | `ndi*.ts` | Output config, diagnostics, observability, frame and audio transport, GPU scene shapes. |
| Agent surface | `agent*.ts`, `schema.ts`, `action-schemas*.ts`, `action-bindings.ts` | Provider-neutral agent runtime types, the `s.*` schema combinator (decoder plus JSON Schema), a parameter schema for every `ActionId`, and how each action reaches its executor. |

```ts
import { decodeSlideElement, CodecError, decoders as d } from '@lumacast/protocol';

try {
  const element = decodeSlideElement(JSON.parse(text), { boundary: 'persisted', operation: 'listSlides', path: '' });
} catch (error) {
  if (error instanceof CodecError) console.warn(error.fieldPath, error.message);
}
```

## Invariants

- Everything that crosses a trust boundary (SQLite JSON columns, bundle archives, IPC arguments, agent tool calls) is decoded here; the unchecked promotion of validated data to a type is confined to `promoteValidated` and `expectEnum` in `codec-core.ts`.
- Decoders reject unknown keys and cap sizes (for example the 10 MB export-text limit).
- Large modules are split by domain behind a stable barrel (`codecs.ts`, `action-schemas.ts`, `deck-bundles.ts`); import from the package root, not the parts.
- A schema for a `site: 'main'` action is declared `satisfies Schema<TheRpcInputType>`, so drift from the IPC contract fails to compile.
- No Node built-ins, React or Electron.

## Adding a codec

Add the decoder in the matching `codecs-*.ts`, export it from the `codecs.ts` barrel, and test it in `tests/packages/protocol/src/` with a valid value, each rejected field, and the error path.

## Depends on / used by

Depends on `@lumacast/kernel`, `composition`, `commands`, `automation`. Used by `apps/cast`, `@lumacast/canvas`, `engine` and `persistence-sqlite`.

Tests: `tests/packages/protocol/`.
