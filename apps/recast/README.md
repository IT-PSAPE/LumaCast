# Recast

Converts, compresses, crops and trims files on this computer.

## Develop

Run from the repository root.

```sh
npm run dev:recast
npm run build:recast
npm run ci -- --app recast --only unit
npm run pack --workspace apps/recast
```

## What it does

| Files | Changes | Saves as |
| --- | --- | --- |
| Video | Trim, cut out sections, split, crop, rotate, mirror, speed, sound, size or quality | MP4, MOV, WebM, MKV, or sound only |
| Pictures | Crop, rotate, mirror, light, size or quality | JPEG, PNG, WebP, AVIF, TIFF |
| Sound | Trim, speed, volume, fades, size or quality | MP3, M4A, WAV, FLAC, OGG, Opus, AIFF |
| PDF | Leave out pages, make smaller | PDF, PNG for each page, text |
| CSV, TSV, JSON | Leave out columns, header row on or off | CSV, TSV, JSON |
| Any file | | ZIP, GZIP |

Up to 200 files of one kind can be open; different kinds together open as an
archive. Animated pictures and multi-page TIFFs use the first frame or page.
PDFs can be up to 128 MB, and tables up to 16 MB and 2 million cells.

Other programs can hand files over: `recast /path/to/video.mp4`, also while
Recast is open, or `open -b com.lumacast.recast` on macOS. They are added to
the open files like dropped ones. Only full paths to existing files count.

Video and sound need FFmpeg, which is not included. Making a PDF smaller or leaving out pages needs
Ghostscript. Recast finds both when they are installed, without a restart.

## Exporting

Files export into the folder chosen last: pictures and sounds a few at once,
videos and files with a typed size one after another. Existing files are
never replaced: the new one gets " (2)". When that folder is gone, the export
fails. A file that fails does not stop the
others, and stopping keeps the finished ones. A video in several
parts, up to 20, becomes one video or a file for each part, "Name-part-1". A typed size is the total for all
open files. Unfinished files are in a hidden `.recast-` folder there, which goes when the
export ends, or at the next start after a crash.

## Code

`main` holds the file system, the tools and the export queue; `renderer` is the
window; `shared/api.ts` is the contract between them. The window knows files by
id and never receives a path. Media work lives in `packages/media-tools`, and
the rules both sides use in `packages/media-model`.
