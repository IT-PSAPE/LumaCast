# Recast

Recast is a standalone Electron app for local file operations. Its React
renderer holds the queue and per-file settings for the session. It uses
`apps/recast/shared/formats.ts` to advertise each operation, input category, and
output format. Main uses the same registry to validate requests. The renderer
uses the shared UI theme and primitives for chrome, navigation, settings,
the queue, and dialogs. File admission and crop coordinates are app-owned
interactions. See
[ADR-0145](../adr/0145-recast-local-file-processing.md) for the processing and
file authority decisions.

Main imports files from a native picker or a trusted operating-system drop.
It resolves their paths and assigns opaque IDs. The renderer receives
metadata, local previews, and result names. IPC checks the sender and the
source IDs. The preview protocol serves audio and video byte ranges only for
admitted media. The output directory comes from the native directory picker,
with Downloads as the initial default.

Sharp handles still image operations, PDFium handles PDF text and raster
output, and Node streams and Yazl handle GZIP and ZIP. External FFmpeg tools
handle media. Ghostscript rewrites or subsets PDFs. The data converter handles
UTF-8 CSV, TSV, and JSON. Each job stages its results within the selected
output directory and publishes each file with an exclusive name. A failed job
cleans up its staging files and any outputs it already published. Export cancellation
signals the active job and stops the renderer from submitting subsequent jobs.
A completed job keeps its results. PDF previews can request a specific source
page through the same checked file identity.

The renderer maintains a single file collection. A workspace projects all files
or one file category from that collection. Export membership, validation, and
bulk changes use that workspace selection. Individual settings follow the file
across views. ZIP results identify their destination and member files.

The app participates in workspace builds, type checks, and validation.
