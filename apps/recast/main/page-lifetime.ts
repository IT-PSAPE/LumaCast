import type { ExportState } from './handlers';
import type { OpenFiles } from './open-files';

/** A page that reloads or crashes starts again empty: nothing may still run or count as open. */
export async function leavePage({ running }: ExportState, files: Pick<OpenFiles, 'clear'>): Promise<void> {
  running?.stop();
  await Promise.all([files.clear(), running?.ended]);
}
