import type { Choices, FileEdit, FileInfo } from '../shared/api';

export type ProblemAction = 'find' | 'remove' | 'archive' | 'open-another' | 'install-ffmpeg' | 'check-again';

/** What the window hands to the middle of the screen. */
export interface StageProps {
  file: FileInfo;
  edit: FileEdit;
  choices: Choices;
  /** An export is running or has just ended; nothing can be changed. */
  locked: boolean;
  /** The file is still being read. */
  opening: boolean;
  /** Width over height the crop must keep, in the source picture before it is turned. Null leaves both sides free. */
  ratio: number | null;
  onEdit(change: Partial<FileEdit>): void;
  onRatioCleared(): void;
  onProblemAction(action: ProblemAction): void;
  toolCheck?: 'checking' | 'still-missing';
  /** Other open files that can still be exported, for the words under a problem. */
  others?: number;
}
