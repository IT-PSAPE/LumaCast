export type ProjectorKind = 'preview' | 'program' | 'multiview';

export const PROJECTOR_WINDOW_NAMES: Record<ProjectorKind, string> = {
  preview: 'lumastream-preview-projector',
  program: 'lumastream-program-projector',
  multiview: 'lumastream-multiview',
};

export const DEFAULT_STREAM_APP_NAME = 'LumaStream';

/** The title of a projector window, prefixed with the name of the app hosting the studio. */
export function projectorTitleForFrameName(frameName: string, appName: string = DEFAULT_STREAM_APP_NAME): string {
  if (frameName === PROJECTOR_WINDOW_NAMES.preview) return `${appName} Preview`;
  if (frameName === PROJECTOR_WINDOW_NAMES.program) return `${appName} Program`;
  if (frameName === PROJECTOR_WINDOW_NAMES.multiview) return 'Multiview';
  return `${appName} Projector`;
}
