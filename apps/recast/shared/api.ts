import type { AudioFormat, AudioStreamInfo, Crop, EncodeSpeed, ImageFormat, Part, QualityCurve, Rotation, VideoCodec, VideoFormat } from '@lumacast/media-model';
import type { ArchiveFormat, DataFormat, Kind, PdfFormat } from './kinds';

/** Why a file cannot be used. The window turns a code into words. */
export type FileProblem =
  | { code: 'unsupported' | 'moved' | 'damaged-picture' | 'picture-too-large' | 'nothing-to-play' | 'needs-ffmpeg'
    | 'locked-pdf' | 'pdf-too-large' | 'data-too-large' | 'empty-table' | 'not-utf8' | 'not-a-table' }
  | { code: 'uneven-rows'; row: number; values: number; expected: number }
  | { code: 'quote-mark'; row: number }
  | { code: 'broken-json'; line?: number };

/** A cell is text; a column is a number column when every filled cell is a number. */
export interface TablePreview { columns: { name: string; numeric: boolean }[]; rows: string[][]; rowCount: number }

export interface FileInfo {
  id: string;
  name: string;
  bytes: number;
  extension: string;
  /** What the file converts as. `other` can only be archived. */
  kind: Kind;
  width?: number;
  height?: number;
  duration?: number;
  framesPerSecond?: number;
  hasAudio?: boolean;
  /** Sound tracks in the file; a video keeps all of them, so sizes count each. */
  audioTracks?: number;
  /** Sound tracks FFmpeg cannot read. Exports go without them. */
  soundLeftOut?: number;
  /** The file has a picture FFmpeg cannot read, so only its sound is used. */
  pictureLeftOut?: boolean;
  /** The first sound track, which decides the data rate a result gets. */
  audio?: AudioStreamInfo;
  hasSubtitles?: boolean;
  hasCover?: boolean;
  /** What the cover adds to a sound that keeps it. */
  coverBytes?: number;
  hdr?: boolean;
  title?: string;
  artist?: string;
  pages?: number;
  /** False when a PDF holds pictures only. */
  hasText?: boolean;
  rows?: number;
  columns?: number;
  /** The player in the window can play it. */
  playable: boolean;
  /** More pages or frames than the first exist, or it is a drawing. */
  detail?: 'first-page' | 'first-frame' | 'drawing';
  problem?: FileProblem;
}

export interface Intake {
  files: FileInfo[];
  /** Files left out because 200 are open. */
  tooMany: number;
  folders: number;
  /** Names that could not be read at all. */
  unreadable: string[];
  /** Files that main already knew. The window may have let some of them go. */
  alreadyOpen: FileInfo[];
  /** The number of the reading message sent for these files, if any. The answer can overtake it. */
  reading?: number;
}

/** Changes that belong to one file. */
export interface FileEdit {
  crop?: Crop;
  rotation?: Rotation;
  mirrored?: boolean;
  start?: number;
  end?: number;
  /** Left out between the two, in order. One without any length only splits the video there. */
  cuts?: Part[];
  /** Every part becomes a file of its own. Otherwise they are joined. */
  separate?: boolean;
  speed?: number;
  gain?: number;
  fadeIn?: number;
  fadeOut?: number;
  light?: number;
  contrast?: number;
  saturation?: number;
  title?: string;
  artist?: string;
  keepCover?: boolean;
  /** 1-based pages left out of a PDF. */
  pagesOut?: number[];
  /** 0-based columns left out of a table. */
  columnsOut?: number[];
  headerRow?: boolean;
}

/** Choices that cover every open file. A typed size is the total for all of them. */
export interface VideoChoices {
  kind: 'video';
  format: VideoFormat | AudioFormat;
  quality: number;
  totalBytes?: number;
  /** Data rates in kbps. */
  videoRate?: number;
  /** Lines, such as 1080 for 1080p: the shorter side. */
  resolution?: number;
  framesPerSecond?: number;
  codec: VideoCodec;
  encodeSpeed: EncodeSpeed;
  audioRate?: number;
  channels?: 1 | 2;
  evenLoudness: boolean;
  colour: 'standard' | 'keep';
  keepSubtitles: boolean;
  keepDetails: boolean;
}
export interface PictureChoices {
  kind: 'picture';
  format: ImageFormat;
  quality: number;
  totalBytes?: number;
  longestSide?: number;
  profile: 'srgb' | 'p3' | 'keep';
  background: 'white' | 'black';
  keepCamera: boolean;
  keepPlace: boolean;
  keepCopyright: boolean;
}
export interface SoundChoices {
  kind: 'sound';
  format: AudioFormat;
  quality: number;
  totalBytes?: number;
  audioRate?: number;
  sampleRate?: number;
  channels?: 1 | 2;
  evenLoudness: boolean;
}
export interface PdfChoices { kind: 'pdf'; format: PdfFormat; size: 'original' | 'smaller' | 'smallest' }
export interface DataChoices { kind: 'data'; format: DataFormat }
export interface ArchiveChoices { kind: 'archive'; format: ArchiveFormat }
export type Choices = VideoChoices | PictureChoices | SoundChoices | PdfChoices | DataChoices | ArchiveChoices;

export interface ExportRequest { files: { id: string; edit: FileEdit }[]; choices: Choices }

export type ExportProblem = 'took-too-long' | 'disk-full' | 'folder' | 'moved' | 'too-much-text' | 'empty-result' | 'needs-ffmpeg' | 'needs-ghostscript' | 'size-unreachable' | 'too-large-for-format' | 'other';

export type ExportEvent =
  | { type: 'started'; id: string }
  /** `fraction` is 0 to 1 for the whole export. */
  | { type: 'progress'; fraction: number; secondsLeft?: number }
  | { type: 'saved'; id: string; name: string; bytes: number; files: number }
  | { type: 'failed'; id: string; problem: ExportProblem; detail?: string };

export interface ExportSummary {
  /** Export continues with other files after one fails, so all three can hold ids. */
  saved: string[];
  failed: { id: string; problem: ExportProblem; detail?: string }[];
  left: string[];
  stopped: boolean;
  /** The folder's own name, for "in Movies". */
  folder: string;
}

export interface Tools {
  ffmpeg: boolean;
  ghostscript: boolean;
  /** Video and sound formats, and video encoders, the installed FFmpeg can make. */
  formats: (VideoFormat | AudioFormat)[];
  codecs: VideoCodec[];
}

export interface Strip { /** One `data:` JPEG per slot, in order. */ frames: string[] }
export interface Wave { /** 0 to 1, evenly spaced over the asked range. */ peaks: number[] }

export interface RecastApi {
  platform: 'darwin' | 'win32' | 'linux';
  /** Windows and Linux: the menu bar, opened from the title bar at a point in the window. */
  openMenu(x: number, y: number): Promise<void>;
  tools(): Promise<Tools>;
  /** Looks for FFmpeg and Ghostscript again and re-reads the files that were waiting for them. */
  checkTools(): Promise<{ tools: Tools; files: FileInfo[] }>;
  openInstallPage(tool: 'ffmpeg' | 'ghostscript'): Promise<void>;
  /** Without a kind the chosen files replace the open ones, so those do not count towards the limit. */
  pickFiles(kind?: Kind): Promise<Intake>;
  /** Files were chosen or dropped and are being read. The first one's name and size, how many there are, and the message's number, which goes up. */
  onReadingFiles(listener: (reading: { name: string; bytes: number; count: number; number: number }) => void): () => void;
  onDroppedFiles(listener: (intake: Intake) => void, onFailure: () => void): () => void;
  /** Files another program handed over, those from before the window was there included. */
  onHandedFiles(listener: (intake: Intake) => void, onFailure: () => void): () => void;
  removeFiles(ids: string[]): Promise<void>;
  /** Files that moved, changed or came back since they were opened. */
  recheckFiles(): Promise<FileInfo[]>;
  /** Lets the person point at a moved file again. */
  findFile(id: string): Promise<FileInfo | null>;
  thumbnail(id: string): Promise<string | null>;
  /** The picture, or a still for video that cannot be played, upright and fitted to `edge` pixels. */
  picture(id: string, edge: number, at?: number): Promise<string | null>;
  mediaUrl(id: string): string;
  strip(id: string, start: number, end: number, count: number): Promise<Strip | null>;
  wave(id: string, start: number, end: number, points: number): Promise<Wave | null>;
  page(id: string, page: number, edge: number): Promise<string | null>;
  table(id: string): Promise<TablePreview | null>;
  /** Size against quality for one file with these choices. Null when it cannot be measured. A newer call for the same file ends the older one. */
  curve(id: string, edit: FileEdit, choices: VideoChoices): Promise<QualityCurve | null>;
  /** The exact size a picture, or a PDF, comes out at. */
  measure(id: string, edit: FileEdit, choices: PictureChoices | PdfChoices): Promise<number | null>;
  /** Asks where to save, starting at the last folder. Null when dismissed. */
  chooseFolder(): Promise<string | null>;
  /** Saves into the folder chosen last. One export at a time. */
  exportFiles(request: ExportRequest): Promise<ExportSummary>;
  onExportEvent(listener: (event: ExportEvent) => void): () => void;
  stopExport(): Promise<void>;
  /** Shows what the last export saved. False when it is gone. */
  showSaved(): Promise<boolean>;
}

export const channels = {
  menu: 'recast:menu', reading: 'recast:reading', tools: 'recast:tools', checkTools: 'recast:check-tools', installPage: 'recast:install-page',
  pick: 'recast:pick', drop: 'recast:drop', handed: 'recast:handed', takeHanded: 'recast:take-handed', remove: 'recast:remove', recheck: 'recast:recheck', find: 'recast:find',
  thumbnail: 'recast:thumbnail', picture: 'recast:picture', strip: 'recast:strip', wave: 'recast:wave', page: 'recast:page', table: 'recast:table',
  curve: 'recast:curve', measure: 'recast:measure',
  folder: 'recast:folder', export: 'recast:export', exportEvent: 'recast:export-event', stop: 'recast:stop', showSaved: 'recast:show-saved',
} as const;

export const FILE_LIMIT = 200;
export const MEDIA_SCHEME = 'recast-media';
