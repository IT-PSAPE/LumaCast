import type { StatusTone } from '@lumacast/ui';

/** The studio's two monitors. */
export type MonitorKind = 'preview' | 'program';

/** Program is green and Preview is orange wherever the studio marks a scene, a source or a monitor. */
export const MONITOR_TONES = { program: 'success', preview: 'warning' } as const satisfies Record<MonitorKind, StatusTone>;

export const MONITOR_LABELS = { program: 'Program', preview: 'Preview' } as const satisfies Record<MonitorKind, string>;
