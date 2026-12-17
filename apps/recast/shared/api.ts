import type { Category, Format, Mode, Tools } from './formats';

export interface FileInfo {
  id: string;
  name: string;
  bytes: number;
  extension: string;
  category: Category;
  width?: number;
  height?: number;
  duration?: number;
  hasAudio?: boolean;
  pages?: number;
  previewable: boolean;
  note?: string;
  issue?: string;
}

export interface Intake {
  files: FileInfo[];
  errors: string[];
}

export interface Crop {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Settings {
  format: Format;
  quality: number;
  crop?: Crop;
  resizeWidth?: number;
  rotation?: 90 | 180 | 270;
  start?: number;
  end?: number;
  firstPage?: number;
  lastPage?: number;
}

export interface ExportRequest {
  ids: string[];
  mode: Mode;
  settings: Settings;
}

export interface ExportedFile {
  id: string;
  name: string;
  bytes: number;
}

export const EXPORT_CANCELLED_MESSAGE = 'Export cancelled.';

export interface Preview {
  thumbnail?: string;
  mediaUrl?: string;
}

export interface Configuration {
  outputFolder: string;
  tools: Tools;
}

export interface RecastApi {
  configuration(): Promise<Configuration>;
  pickFiles(category?: Category): Promise<Intake>;
  onDroppedFiles(listener: (paths: Intake) => void): () => void;
  removeFiles(ids: string[]): Promise<void>;
  chooseFolder(): Promise<string | null>;
  preview(id: string, page?: number): Promise<Preview>;
  exportFiles(request: ExportRequest): Promise<ExportedFile[]>;
  cancelExport(): Promise<void>;
  reveal(id: string): Promise<void>;
  openOutputFolder(): Promise<void>;
}

export const channels = {
  configuration: 'recast:configuration',
  pick: 'recast:pick',
  drop: 'recast:drop',
  remove: 'recast:remove',
  folder: 'recast:folder',
  preview: 'recast:preview',
  export: 'recast:export',
  cancelExport: 'recast:cancel-export',
  reveal: 'recast:reveal',
  openFolder: 'recast:open-folder',
} as const;
