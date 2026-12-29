# @lumacast/photo-imaging

`createPhotoEngine()` opens, renders, measures and exports photos. It runs in
Node and in Electron's main or utility processes; `src/engine-types.ts` is the
contract.

The work is done by [`@lumacast/photo-native`](../photo-native/README.md). This
package reads JPEG, PNG, TIFF and WebP through Sharp with their colour profiles,
reads camera data, finds lens profiles, keeps opened photos in memory and
decides what goes first. Importing it loads neither addon; the first call does.

With `withinOriginal`, which every export uses, a JPEG or WebP that would be
larger than its original is encoded again in a lower quality, down to 80. An
original compressed harder than that still grows a little. PNG is lossless and
has no such limit.

The Lensfun profiles are distributed under CC BY-SA 3.0. See
[third-party notices](THIRD_PARTY_NOTICES.md).
