# Recast

Local batch conversion, compression, editing and archiving.

## Develop

Run from the repository root.

```sh
npm run dev:recast
npm run build:recast
npm run ci -- --app recast --only unit
npm run pack --workspace apps/recast
```

## Supported operations

| Files | Operations |
| --- | --- |
| Images | Convert, compress, crop, rotate and resize |
| Video | Convert, compress, trim and extract audio |
| Audio | Convert, compress and trim |
| PDF | Render pages, extract text or pages, and compress |
| CSV, TSV, JSON | Convert tabular data |
| Regular files | Create ZIP or GZIP archives |

Media processing needs FFmpeg and FFprobe. PDF compression and page extraction
need Ghostscript. The **Supported formats** dialog reports missing tools.
Restart Recast after installing them.

## Workspaces

Drop files into a workspace or choose **Add files**. **All files** shows mixed
batches, and each category shows its own files and settings. Choose a tool,
select the files to include and review settings before export.

**Save to** defaults to Downloads. Existing outputs receive distinct names.
Cancel stops the active batch; completed files remain available through
**Show in folder**. Retrying a partial failure processes outstanding files.

Image exports use the first frame or page. PDF-to-PDF export may flatten
interactive features. PDF input is limited to 128 MB, tabular input to 16 MB,
and a workspace to 200 files.
