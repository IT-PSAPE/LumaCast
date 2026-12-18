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

## Catalog and recovery

The user-data directory holds `catalog.json`, its edit journal and a rolling
backup. Flux preserves damaged catalogs during recovery. Removed photos remain
restorable in **Library > Recently removed** for 30 days, including after
restart. Removing a catalog entry never deletes the original.

## Agent access

Enable **Agent access** from the header menu to expose the local MCP endpoint.
It listens on `127.0.0.1`, requires a bearer token and limits import and export
to allowed folders. The displayed client configuration runs `mcp/stdio.mjs`
with Node.js. Turning access off closes the endpoint and removes the
connection file.

Photo processing and RAW workers live in `@lumacast/photo-imaging`. See its
[consumer requirements](../../packages/photo-imaging/README.md).
