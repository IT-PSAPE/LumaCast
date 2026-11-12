# @lumacast/markers

Timed lyric cues shared by LumaCast (records audio-sync markers) and LumaChord (imports them to build a lyric video and exports them back). Headless: no Node built-ins, Electron, React or third-party dependencies. Depends on nothing.

## Public API (`src/index.ts`)

| Export | Purpose |
| --- | --- |
| `TimedCue`, `ParseResult`, `CueFormat` | The cue model (`order`, `startMs`, `endMs` or null, `text`), the parse result (`cues` plus `warnings`), and `'csv' \| 'lrc' \| 'srt'`. |
| `parseLrc` / `formatLrc` | LRC (`[mm:ss.xx]` lines; no end time, a cue runs to the next). |
| `parseSrt` / `formatSrt` | SubRip. |
| `parseCsv` / `formatCsv` | CSV (no end time, a cue runs to the next). |
| `parseTimestamp` / `formatTimestamp` | The timestamp grammar the formats share. |
| `detectCueFormat`, `parseCues(text, format)`, `formatCues(cues, format)` | Sniff the format from content and dispatch to the right parser or formatter. |

```ts
import { detectCueFormat, parseCues, formatCues } from '@lumacast/markers';

const format = detectCueFormat(fileText);
const { cues, warnings } = parseCues(fileText, format);
const srt = formatCues(cues, 'srt');
```

## Invariants

- Parsers never throw on malformed lines: they skip the line and report it in `warnings`, so an import shows what was ignored instead of failing wholesale.
- Formats without an end time (CSV, LRC) yield `endMs: null`; only SRT carries both bounds.

## Used by

`apps/cast` (audio-sync markers) and `apps/chord` (lyric timing import and export).

Tests: `tests/packages/markers/`.
