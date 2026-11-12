// The user-facing sentence for a referenced media file that is not available.
// With a reason from main (the project opened, its file could not be admitted)
// it says what went wrong and where; without one (the file loaded and later
// failed, or the reference changed) it falls back to the plain "missing".
import type { MediaFailureDetail } from '../store/types';

function baseName(filePath: string): string {
  return filePath.split(/[\\/]/).filter(Boolean).pop() ?? filePath;
}

export function describeMediaFailure(label: 'Audio' | 'Background', failure: MediaFailureDetail | null): string {
  if (!failure) return `${label} file missing`;
  switch (failure.reason) {
    case 'not-found': return `${label} file not found at ${failure.path}`;
    case 'unsupported': return `${label} file type is not supported: ${baseName(failure.path)}`;
    case 'too-large': return `${label} file is too large to use: ${baseName(failure.path)}`;
    case 'unreadable': return `${label} file could not be read at ${failure.path}`;
  }
}
