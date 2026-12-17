# ADR-0145: Recast processes admitted files locally

## Status

Implemented.

## Context

Recast needs to handle large user-selected files, several format families,
and batches containing unrelated file types. A hosted conversion service
would add an upload path and require handling user files outside the device.
Bundling FFmpeg and Ghostscript would require separate cross-platform binary
distribution, codec and licensing decisions, and update maintenance.

## Decision

Run file operations on the device. Bundle the suite's existing native image,
PDF, and archive libraries. Discover FFmpeg, FFprobe, and Ghostscript on the
host and expose availability in the format registry. Launch the discovered
executables directly using argument arrays. Restrict FFmpeg input demuxers
and protocols for admitted media and use Ghostscript's safer mode.

Keep file authority in main. The renderer submits typed operations against
IDs granted by the OS file picker or trusted drop events. Use a user-selected
output directory and unique staging files. Publish with an exclusive hard
link where supported, and use exclusive copying on other filesystems.
Always preserve source files and existing outputs.

## Consequences

Image and data conversion, PDF raster and text export, and archiving work
with the app's packaged dependencies. Audio and video processing and PDF
rewriting depend on local tool installation. Large media and archives can
stream or transcode without passing their source contents through IPC.
