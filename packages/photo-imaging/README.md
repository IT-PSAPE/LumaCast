# @lumacast/photo-imaging

`createPhotoEngine()` opens, renders, measures and exports photos. It runs in
Node and in Electron's main or utility processes; `src/engine-types.ts` is the
contract.

The work is done by [`@lumacast/photo-native`](../photo-native/README.md). This
package reads JPEG, PNG, TIFF and WebP through Sharp with their colour profiles,
reads camera data, finds lens profiles, keeps opened photos in memory and
decides what goes first. Importing it loads neither addon; the first call does.

The Lensfun profiles are distributed under CC BY-SA 3.0. See
[third-party notices](THIRD_PARTY_NOTICES.md).
