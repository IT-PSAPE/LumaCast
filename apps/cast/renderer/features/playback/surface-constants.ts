import type { StatusTone } from '@lumacast/ui';
import type { ProgramSurfaceKind } from '../../types/ui';

export const SURFACE_LABELS: Record<ProgramSurfaceKind, string> = {
  program: 'Program',
  monitor: 'Preview',
  stage: 'Stage',
};

/** Program is green and Preview is orange, as in Stream. */
export const SURFACE_TONES: Record<ProgramSurfaceKind, StatusTone> = {
  program: 'success',
  monitor: 'warning',
  stage: 'neutral',
};

export const SURFACE_ORDER: ProgramSurfaceKind[] = ['program', 'monitor', 'stage'];
