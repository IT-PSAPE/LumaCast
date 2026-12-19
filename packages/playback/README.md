# @lumacast/playback

Pure playback decisions for overlays, layer transitions, media residency and
clock projection. Callers own timers, media elements and state.

## Time

Pass the current time into the functions. Invalid clock samples return
`null`; known loops project within their duration.

## Portable package check

```sh
npm run verify:portable --workspace @lumacast/playback
```

The check packs and installs a temporary artifact offline and verifies Node ESM
and strict NodeNext types. Append `-- --pack-destination <directory>` to retain
the tarball.
