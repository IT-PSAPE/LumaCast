import type { ExportSummary } from '../shared/api';

/**
 * Events and replies travel separately and can overtake each other. With the number of events sent,
 * the preload holds the reply back until the window has had them all.
 */
export interface ExportReply { summary: ExportSummary; events: number }
