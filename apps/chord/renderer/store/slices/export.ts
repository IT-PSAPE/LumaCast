// Export job state, the export-operation registry, and cue-file export.
import { formatCues } from '@lumacast/markers';
import { timedCuesFromCues } from '../../../shared/cue-model';
import { createExportOperations } from '../export-operation';
import { timelineEndMs } from '../../utils/timeline-end';
import type { ChordStoreImpl, SliceContext } from '../internal';
import type { ExportJobState } from '../types';

export function emptyExportJob(): ExportJobState {
  return { status: 'idle', percent: 0, etaMs: null, outputPath: null, error: null };
}

type ExportSlice = Pick<ChordStoreImpl, 'exportJob' | 'exportOperations' | 'setExportJob' | 'exportCueFile'>;

export function createExportSlice({ api, get, set, documentSession, subscribe }: SliceContext): ExportSlice {
  return {
    exportJob: emptyExportJob(),
    exportOperations: createExportOperations({ getDocumentSession: () => documentSession.current, subscribe }),

    // ── Export ───────────────────────────────────────────────────────
    setExportJob: (patch) => set((state) => ({ exportJob: { ...state.exportJob, ...patch } })),

    exportCueFile: async (format) => {
      const project = get().document.project;
      const end = Math.max(0, timelineEndMs(project));
      const timed = timedCuesFromCues(project.cues, end);
      const text = formatCues(timed, format);
      const suggestedName = `${project.title || 'lyrics'}.${format}`;
      await api.exportCues(text, format, suggestedName);
    },
  };
}
