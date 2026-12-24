import type { ExportProblem, FileProblem } from '../shared/api';

/** A file that cannot be used, with the reason as a code. */
export class FileError extends Error {
  constructor(readonly problem: FileProblem) {
    super(problem.code);
    this.name = 'FileError';
  }
}

/** One file of an export that failed for a known reason. */
export class ExportError extends Error {
  constructor(readonly problem: ExportProblem, detail = '', options?: ErrorOptions) {
    super(detail, options);
    this.name = 'ExportError';
  }
}

export function errorCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | undefined)?.code;
}
