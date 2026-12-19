import { Broadcast, Lightning, MonitorPlay, Palette, PencilSimple, ProjectorScreen, Stack, type Icon } from '@phosphor-icons/react';
import type { WorkbenchMode } from '../../types/ui';

export interface WorkbenchModeEntry {
  id: Exclude<WorkbenchMode, 'settings'>;
  label: string;
  Icon: Icon;
}

/** The modes always in the toolbar. */
export const MAIN_MODES: readonly WorkbenchModeEntry[] = [
  { id: 'show', label: 'Show', Icon: ProjectorScreen },
  { id: 'stream', label: 'Stream', Icon: Broadcast },
  { id: 'item-editor', label: 'Edit', Icon: PencilSimple },
];

/** The modes behind the toolbar's More views menu. */
export const EXTRA_MODES: readonly WorkbenchModeEntry[] = [
  { id: 'theme-editor', label: 'Themes', Icon: Palette },
  { id: 'overlay-editor', label: 'Overlay', Icon: Stack },
  { id: 'stage-editor', label: 'Stage', Icon: MonitorPlay },
  { id: 'automation-editor', label: 'Automations', Icon: Lightning },
];
