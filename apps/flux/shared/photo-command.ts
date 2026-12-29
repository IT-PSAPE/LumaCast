import type {
  AppDelta,
  AutoJob,
  AutoLight,
  AutoSettings,
  Crop,
  CropShape,
  EditRequest,
  ExportJob,
  ExportOptions,
  Flag,
  LensProfile,
  Photo,
  Recipe,
  RemovedBatch,
} from '@lumacast/photo-model';

type PhotoId = { id: string };
export type RevisionInput = PhotoId & { expectedRevision: number };
export type RevisionResult = Pick<Photo, 'id' | 'revision'>;
/** Suggestions change nothing. Pass the recipe on screen when it is not saved yet. */
type Unsaved = PhotoId & { recipe?: Recipe };
export type LensChoice = { id: string; name: string; maker: string };
/** `cancelled`: stopped by a person before every file was read. `unfinished`: the source went away on the way, or with `diskFull` there is no room for the copies; the import waits among the `imports`. */
export type ImportAnswer = {
  shootId: string | null;
  imported: string[];
  found: string[];
  already: string[];
  errors: { path: string; message: string }[];
  /** The name of the shoot that was here before and that the new photos went to, when the request named none. */
  joined?: string;
  cancelled?: true;
  unfinished?: true;
  diskFull?: true;
  /** The folder photos of a memory card were copied to. */
  copiedTo?: string;
  /**
   * For a memory card: photos copied now, and photos on it that are not safely on a disk. The card can be emptied only
   * when `notCopied` and `otherFiles` are both here and both 0; say nothing about it otherwise.
   */
  copied?: number;
  notCopied?: number;
  /** Everything else that is only on the card, but for what cameras and systems write for themselves. Absent on any doubt: something could not be read, or the card was pulled. */
  otherFiles?: number;
};
type Contract<Args, Result> = { args: Args; result: Result };

/** The desktop command contract. Runtime validation remains in Commands.run. */
export interface PhotoCommandMap {
  /** What changed since a version from an earlier delta (omit for the full state); keeps command refreshes O(changes). */
  get_app_delta: Contract<{ since?: number }, AppDelta>;
  set_selection: Contract<{ ids: string[] }, void>;

  /**
   * Files and folders. Without `shootId` they go to the shoot that came from this same folder; or, if all were taken
   * within 12 hours of it, to the only shoot that photos of this import are in already, or the one that came from
   * a folder around this one; else to a new one, named after the folder. A given `name` is for a new shoot. Photos appear as they are read, or at
   * the end when only all of them tell which shoot it is; all of them are one undo step.
   * A photo is the same photo when its size and capture time (else its modified time) match, along with its
   * path or its name; a used memory card brings new photos under old names.
   * One already here is not added twice. One whose original had gone missing is found again, with its edits.
   *
   * Photos on a memory card (a camera's folder on another drive than the system's) are copied to a folder named
   * after the shoot in the copy folder, and the library has the copies. Everything else stays where it is.
   * COPY_FOLDER when that folder cannot be written to, COPY_FOLDER_ON_CARD when it is on the card itself. The import
   * then waits for another one.
   */
  import_photos: Contract<{ paths: string[]; shootId?: string; name?: string }, ImportAnswer>;
  /** Goes on with an import that stopped (see `imports` in the delta), into the same shoot unless a card holds other photos by now. SOURCE_AWAY when its source cannot be reached. */
  continue_import: Contract<PhotoId, ImportAnswer>;
  /** Gives up what is left of an import that stopped. */
  forget_import: Contract<PhotoId, void>;
  /** Whether any of these are on a memory card, how many photos are there (also those in the library), and where they would be copied to. */
  look_at_import: Contract<{ paths: string[] }, { card: boolean; photos: number; copyFolder: string }>;
  get_copy_folder: Contract<undefined, string>;
  /** Remembered for every later import of a card, whoever starts it. Makes the folder if need be; COPY_FOLDER when it cannot be written to, and then the one before stays. */
  set_copy_folder: Contract<{ directory: string }, string>;
  import_progress: Contract<undefined, { done: number; total: number } | null>;
  /** Keeps what has arrived. */
  cancel_import: Contract<undefined, void>;
  rename_shoot: Contract<{ id: string; name: string }, void>;
  set_shoot_auto: Contract<{ id: string; auto: AutoSettings }, void>;
  /** Takes the shoot and its photos out of the library, and stops imports into it; the originals stay. Restoring its photos brings the shoot back. */
  remove_shoot: Contract<{ id: string }, string[]>;
  remove_photos_from_library: Contract<{ ids: string[] }, string[]>;
  /** Photos that are here already are left out; it fails only when that is all of them. Returns the ones that came back. */
  restore_photos_to_library: Contract<{ ids: string[] }, string[]>;
  list_removed_photos: Contract<undefined, RemovedBatch[]>;
  update_photos_metadata: Contract<{ ids: string[]; rating?: number; flag?: Flag | null }, string[]>;

  /** All or nothing. Calls with the same `editSessionId` (one drag, one held key) are one undo step. */
  apply_batch_edits: Contract<{ edits: EditRequest[]; editSessionId?: string }, RevisionResult[]>;
  /** Back to how the photos arrived; the lens profile stays. */
  reset_edits: Contract<{ photos: RevisionInput[] }, RevisionResult[]>;
  /**
   * One stack for the whole library, whoever made the change: edits, flags, stars, removals. A batch
   * or a run of Auto is one step. Lasts until the app closes. Null when there is nothing to take back.
   * With `step` (from `history`), undo acts only while that step is still the last, and answers null otherwise.
   */
  undo: Contract<{ step?: string } | undefined, { ids: string[]; label: string } | null>;
  redo: Contract<undefined, { ids: string[]; label: string } | null>;

  suggest_light: Contract<Unsaved, AutoLight>;
  suggest_white_balance: Contract<Unsaved & { at?: [number, number] }, Pick<Recipe, 'temperature' | 'tint'>>;
  /** Null when nothing in the picture shows which way is up. */
  suggest_straighten: Contract<Unsaved, { straighten: number } | null>;
  /** Frames the people. Null when the picture is not clearly of people. `everyone` is false when the shape cannot hold them all. */
  suggest_crop: Contract<Unsaved & { shape: CropShape }, { crop: Crop; everyone: boolean } | null>;
  get_lens_match: Contract<PhotoId, { profile: LensProfile | null; message: string }>;
  /** Lenses in the database that fit this photo's camera, for choosing by hand. */
  list_lenses: Contract<PhotoId & { query?: string }, LensChoice[]>;
  get_lens_profile: Contract<PhotoId & { lensId: string }, { profile: LensProfile | null; message: string }>;

  /**
   * Runs in the background; progress arrives with `get_app_delta` as `auto`. It leaves a person's work alone:
   * it flags only unflagged photos, crops and straightens only uncropped, level ones, sets light only where
   * light is untouched or was set by Auto, and skips a photo that changed while it ran. `redo` lifts all but the last.
   */
  start_auto: Contract<{ ids: string[]; settings: AutoSettings; redo?: boolean }, AutoJob>;
  cancel_auto: Contract<undefined, void>;

  /** Numbered in the order of `ids`. */
  export_photos: Contract<Pick<ExportOptions, 'ids' | 'directory'> & Partial<Omit<ExportOptions, 'ids' | 'directory'>>, ExportJob>;
  /** For a job that `canRetry`: exports what it could not, with the edits, names and folder of then. */
  retry_export: Contract<PhotoId, ExportJob>;
  cancel_export_job: Contract<PhotoId, ExportJob>;
}

export type PhotoCommandName = keyof PhotoCommandMap;
export type PhotoCommandArgs<Name extends PhotoCommandName> = undefined extends PhotoCommandMap[Name]['args']
  ? [args?: PhotoCommandMap[Name]['args']]
  : [args: PhotoCommandMap[Name]['args']];
export type PhotoCommandResult<Name extends PhotoCommandName> = PhotoCommandMap[Name]['result'];
export type PhotoCommandRequest = {
  [Name in PhotoCommandName]: [name: Name, ...args: PhotoCommandArgs<Name>];
}[PhotoCommandName];
export type PhotoCommand = <Request extends PhotoCommandRequest>(
  ...request: Request
) => Promise<PhotoCommandResult<Request[0]>>;
