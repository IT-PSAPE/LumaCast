import type { Histogram, Recipe } from '@lumacast/photo-model';
import type { AppCommand } from './app-command';
import type { AssistantBridge } from './assistant-bridge';
import type { PhotoCommand } from './photo-command';

/** A picture for the screen. The photo is named by id; the window never handles a path. */
export type ViewRequest = {
  id: string;
  recipe: Recipe;
  /** Longest side of the whole finished picture in device pixels; never enlarges. Leave out for full size. */
  maxEdge?: number;
  /** Only this part of the finished picture, 0..1. */
  region?: { x: number; y: number; width: number; height: number };
  /** The whole frame, for the crop tool. */
  uncropped?: boolean;
  histogram?: boolean;
  /** The strength of this mask instead of the picture. */
  maskId?: string;
  /**
   * Requests on one lane replace each other: when a newer one arrives, an older one still waiting
   * is dropped and answered with null. Leave out to always get an answer.
   */
  lane?: string;
};
export type ViewFrame = { width: number; height: number; /** RGBA, sRGB. */ data: Uint8ClampedArray<ArrayBuffer>; histogram?: Histogram };

export interface DesktopAPI {
  platform: NodeJS.Platform;
  command: PhotoCommand;
  render: (request: ViewRequest) => Promise<ViewFrame | null>;
  /**
   * For <img>. Follows the photo's edits through `revision`. Pass whether the photo has `measures`:
   * a new RAW file first shows the camera's own preview, and its render is ready when they arrive.
   */
  thumbnailUrl: (id: string, revision: number, measured?: boolean) => string;
  /** For <img>, while the one above is being made: an earlier picture, or none. */
  lastThumbnailUrl: (id: string, revision: number) => string;
  /** For <img>: the camera's own picture inside a RAW file, large enough for the stage, while the photo itself is read. */
  previewUrl: (id: string) => string;
  chooseImport: (folder?: boolean) => Promise<string[]>;
  chooseDirectory: () => Promise<string | null>;
  pathsForFiles: (files: File[]) => string[];
  /** Shows a finished export in the file manager. */
  revealExport: (jobId: string) => Promise<void>;
  onChange: (callback: () => void) => () => void;
  onMenuCommand: (callback: (command: AppCommand) => void) => () => void;
  showApplicationMenu: (x: number, y: number) => Promise<void>;
  assistant: AssistantBridge;
  /** What happened to a damaged catalog at launch; answered once. */
  takeRecoveryNotice: () => Promise<boolean>;
  /** Shows the damaged library that was set aside in the file manager. */
  revealDamagedLibrary: () => Promise<void>;
}
