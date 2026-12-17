# Recast

Recast is a desktop workbench for converting, compressing, and editing local
files. Run these commands from the workspace root.

```sh
npm run dev:recast
npm run build:recast
npm run preview --workspace apps/recast
npm run e2e:ci --workspace apps/recast
npm run pack --workspace apps/recast
```

The built workspace lives in `apps/recast/out`. Packaging creates a local
unpacked app under `apps/recast/dist`.

## File support

| Files | Operations |
| --- | --- |
| JPEG, PNG, WebP, AVIF, TIFF, GIF, SVG | Convert to JPEG, PNG, WebP, AVIF, or TIFF. Compress to WebP, JPEG, AVIF, or PNG. Crop, rotate, and resize. |
| MP4, MOV, M4V, WebM, MKV, AVI, MPEG, MPEG-TS, FLV, WMV, 3GP, MXF, OGV | Convert to MP4, WebM, MOV, or MKV. Compress, trim, or extract audio. |
| MP3, WAV, M4A, FLAC, AAC, Ogg, Opus, AIFF, ALAC, WMA, APE, CAF, AC-3, AMR, WavPack, TTA | Convert, compress, and trim. Output formats include MP3, WAV, M4A, FLAC, Ogg Vorbis, Opus, and AIFF. |
| PDF | Export up to 100 selected pages as PNG files, extract selectable text, compress, or extract a continuous page range as PDF. |
| CSV, TSV, JSON | Convert between formats. Tabular JSON uses objects for rows and keys for columns. |
| Any regular file | Bundle files into a ZIP or produce one GZIP per file. |

Media processing needs **FFmpeg and FFprobe** installed on the machine.
FFmpeg needs the H.264, VP9, AAC, MP3, Vorbis, and Opus encoders for all listed
exports. PDF compression and PDF-to-PDF page extraction need **Ghostscript**.
Recast checks the system executable search path and the standard Homebrew or
MacPorts locations on macOS. The Supported formats dialog shows missing tools.
Restart Recast after installing a tool.

Drop files into a workspace or choose **Add files**. Use **All files** for a
mixed batch, or open Images, Video, Audio, PDFs, Data, or Other files to work
with one type. The workspace remembers its tool and selected file. A drop can
contain several types in any workspace. **View all files** shows the full import.

The tool bar appears after import. **Choose tool** lets you choose before adding
files. In Convert, choose an output format directly on a file's row. Open its
**Options** to set quality or a PDF page range. Check the files to include, or
use **File actions** to change the whole workspace selection.

In Edit, draw a crop or use the media playhead to mark a clip. Open **Crop
coordinates** or **Exact trim times** for numeric entry. Browse a PDF to choose
the pages to extract. **Files in this workspace** opens the list for batch edits.
Recast preserves the values when you close a section. **Review settings** opens
the affected file and focuses the field that needs correction. Only changed
files are saved in Edit. Compression results report the actual size change.

**Save to** defaults to Downloads. Existing outputs receive distinct names.
A running batch shows the current job and can be cancelled. Completed jobs
remain available through **Show in folder**. Retrying a partially failed batch
processes the outstanding files.

Image exports use the first frame or page and rasterize SVG. Media exports
keep the first video and audio tracks where applicable. PDF-to-PDF export can
flatten interactive features. PDF processing accepts files up to 128 MB.
Tabular conversion accepts UTF-8 files up to 16 MB. The workspace holds up to
200 files at a time.
