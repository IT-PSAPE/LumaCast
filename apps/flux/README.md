# Lumaflux

Local photo editor: a catalog of non-destructive edits over originals that stay where they are, with an MCP endpoint for agents.

## Commands

Run from `apps/flux` (Node from `.nvmrc`):

- `npm run dev` / `npm run build` / `npm run typecheck`
- `npm run dist:mac|dist:win|dist:linux`
- `npm run e2e` (hidden-Electron end-to-end run; needs a display)
- Tests (from the repo root): `npx vitest run tests/apps/flux tests/packages/photo-*`
- Catalog persistence benchmark: `npx tsx packages/photo-library/script/bench-persistence.mts 5000`

## Layout

| Path | Role |
| --- | --- |
| `main/` | Electron main: IPC (sender-gated), `lumaflux://` thumbnails and previews, agent endpoint, catalog recovery |
| `renderer/` | React UI; windowed gallery grid and filmstrip, editor (Adjustments, Viewer, Histogram) |
| `shared/` | Process-neutral contracts (`photo-command.ts`, `desktop-api.ts`) |
| `packages/photo-model` | Types and zod schemas (recipe, photo, state) |
| `packages/photo-imaging` | Render pipeline, RAW decode, render worker pool |
| `packages/photo-library` | `PhotoService` (catalog), `Commands`, export manager |

## Data

Stored in the Electron user-data directory (`Lumaflux` packaged, `lumaflux` in development; override with `LUMAFLUX_DATA_DIR`):

| File | Purpose |
| --- | --- |
| `catalog.json` | Snapshot of all photos, recipes and edit history (carries an `epoch`) |
| `catalog.json.journal` | Edits since the snapshot, one JSON line each holding only the changed fields (history as slices); folded into the snapshot at 200 entries, 8 MB, on quit, and after 30 s idle once it passes 25 lines or 256 KB |
| `catalog.json.bak` | The previous snapshot, written before each snapshot replace |
| `catalog.json.damaged-<time>` | A damaged catalog set aside during recovery (never deleted) |
| `catalog.json.trash.json` | Photos removed from the library, with edits and history, kept 30 days (Recently removed) |
| `catalog.selection.json` | Session selection, written lazily |
| `settings.json` | Agent access: `enabled` and allowed folders |
| `mcp-connection.json` | Endpoint URL and bearer token (0600); exists only while agent access is on |

Recovery: an unreadable `catalog.json` restores `catalog.json.bak`; a missing one with a backup present also restores the backup. With no usable backup, Flux asks before starting fresh. Edits are non-destructive and originals are never modified. "Remove from library" keeps the photos and their edits for 30 days, across restarts: Undo (toast or Cmd/Ctrl+Z) restores them, and so does Library > Recently removed.

## Agent access (MCP)

Off by default. Enable it in Agent access (header menu): the endpoint listens on `127.0.0.1` only, requires the bearer token, rejects browser origins, and agents may import from or export to the folders you allow. Add the shown client configuration to an MCP client (requires Node.js); it runs `mcp/stdio.mjs`, which reads `mcp-connection.json`. Turning access off closes the endpoint and deletes that file.

## Keyboard

Gallery: arrows, Home/End, PageUp/PageDown move between photos (the grid is one tab stop); Enter opens the photo in the editor; Space or click selects (Shift/Cmd/Ctrl extend); F favourite; 0-5 rate; Delete removes from the library; G library; E edit. Cmd/Ctrl+Z in the Library undoes the latest removal, rating or favourite, then the active photo's edits; in the editor it undoes the photo's last edit. Flux is dark-only (ADR 0140).

See [docs/architecture/flux.md](../../docs/architecture/flux.md) and ADRs 0046, 0128, 0134, 0140 and 0141.
