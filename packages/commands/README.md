# @lumacast/commands

Every command vocabulary in one place: keyboard shortcuts, the native application menu, and the canonical agent/MCP `ActionId` registry that the other two map into.

## Public API (`src/index.ts`)

| Module | Exports |
| --- | --- |
| `shortcuts`, `shortcut-matching` | `ShortcutActionId`, the default shortcut table, and headless matchers that test a `KeyboardEvent` against it (no DOM dependency in the matching logic). |
| `app-menu`, `menu-command-claims` | `AppMenuCommandId` (what the native menu sends to the renderer) and the claim helpers that stop menu accelerators and renderer shortcuts firing together. |
| `actions` | `ActionRiskClass` (`read`, `write`, `destructive`) and `ActionExecutionSite` (`main` or `renderer`). |
| `action-registry` | `ActionId`, `ActionMetadata`, `ACTION_METADATA`, `ACTION_IDS`, and `SHORTCUT_ACTION_TO_ACTION_ID` / `APP_MENU_COMMAND_TO_ACTION_ID` (legacy ids to canonical ids). |

```ts
import { ACTION_METADATA, SHORTCUT_ACTION_TO_ACTION_ID } from '@lumacast/commands';

const id = SHORTCUT_ACTION_TO_ACTION_ID.duplicateSelection; // 'element.duplicateSelection'
const { risk, site } = ACTION_METADATA[id!];
```

## Adding an action

1. Add the id to the `ActionId` union in `src/action-ids.ts` (naming: `<domain>.<verbNoun>`).
2. Add its entry to the matching domain table (`action-metadata-library`, `-system`, `-canvas` or `-editor`); `ACTION_METADATA` is typed `Record<ActionId, ActionMetadata>`, so a missing or stray entry fails to compile.
3. Give it a parameter schema in `@lumacast/protocol` (`action-schemas-*.ts`) and a binding in `action-bindings.ts`; the protocol completeness test fails until both exist.

## Invariants

- One id per agent-meaningful operation, not per RPC method. Per-type methods collapse into a generic action (`item.rename`).
- `risk` is what the agent runtime reads to decide whether to ask for confirmation: do not downgrade it casually.
- No Electron, React or Node imports.

## Used by

`apps/cast` (shortcuts, menu, command surfaces) and `@lumacast/protocol` (agent schemas are keyed by `ActionId`).

Tests: `tests/packages/commands/`.
