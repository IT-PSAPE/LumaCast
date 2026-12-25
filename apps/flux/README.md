# LumaFlux

A non-destructive photo catalog and editor. Original files remain in place.

## Develop

Run from the repository root.

```sh
npm run dev:flux
npm run typecheck --workspace apps/flux
npm run ci -- --app flux --only unit
```

Set `LUMAFLUX_DATA_DIR` for an isolated catalog.

The photo engine is a native addon; `npm run dev:flux` and the build make it
when it is missing or out of date.

## How it is put together

| Process | What it does |
| --- | --- |
| main (`main/`) | the library (`@lumacast/photo-library`), thumbnails, menu, assistant |
| engine (`main/engine/host.ts`) | reads and renders photos (`@lumacast/photo-imaging`) |
| window (`renderer/`) | everything on screen, through `shared/desktop-api.ts` |

Pictures for the stage go straight from the engine to the window over a message
port. The window names photos by id; only main and the engine know paths. If a
file brings the engine down, it is started again, the work under way is tried
once more, and only the photo at fault fails.

## Library

The user-data directory holds `catalog.json`, its edit journal, a rolling
backup, the removed photos and `thumbnails/`, which can be deleted at any time.
Originals are never changed, moved or deleted. A photo whose original is gone
is left out until the file returns. An import cut short by closing the app goes
on at the next start. Removed photos can be put back under
**File > Recently Removed**.

Photos stay where they are, except those on a memory card (a camera's folder on
another drive than the system's): they are copied to `Pictures/LumaFlux/<shoot>`
or the folder a person chose (`copy-folder.json`), so the card can be emptied.
Undoing such an import leaves the copies. LumaFlux says that a card can be
emptied only when it has seen every file on it and all are on another drive.

A catalog from an earlier version is upgraded when it is opened. An untouched
copy of the old files stays in `catalog.json.before-upgrade/`.

## Assistant

Open the assistant from the button at the right of the status bar, or with
Mod+J. Set it up in **Settings > Assistant**. It is the assistant of LumaCast,
from `packages/agent-*`; `main/assistant` and `renderer/assistant` add what is
LumaFlux's own.

The chat and other apps use the same tools, in `main/mcp/tools.ts`. Looking and
editing are allowed, and every edit is an ordinary undo step. Import and export
ask first, and use the chosen folders only. An outside app that can't show the
question is told what to allow in Settings.

Other apps on this computer connect over MCP once that is turned on. The
endpoint listens on `127.0.0.1` and requires a token that changes with every
launch. The configuration shown in Settings runs `mcp/stdio.mjs` with Node.js.
Turning it off closes the endpoint to other apps and deletes the connection
file.

Photos can be attached to a message, and a model that can't take pictures says
so. What an assistant is told about editing is
[one text](skills/professional-photo-editing/SKILL.md), also usable as a skill.
