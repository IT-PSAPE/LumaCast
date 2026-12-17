/**
 * Pure policy for confirming quit/close while the operator is on air.
 * The Electron dialog call lives in `confirmLiveQuit`; everything else is data.
 */
export interface LiveActivity {
  streamOutputs: number;
  recordings: number;
  ndiSending?: boolean;
}

/** What ends the live outputs: leaving the app, or reloading the page that draws them. */
export type LiveStopAction = 'quit' | 'reload';

export interface LiveQuitPrompt {
  type: 'warning';
  signal?: AbortSignal;
  message: string;
  detail: string;
  buttons: [string, string];
  defaultId: 1;
  cancelId: 1;
  noLink: true;
}

export const STOP_AND_QUIT_INDEX = 0;

export function isLive(activity: LiveActivity): boolean {
  return activity.streamOutputs > 0 || activity.recordings > 0 || activity.ndiSending === true;
}

function plural(count: number, singular: string, pluralForm: string): string {
  return count === 1 ? singular : pluralForm;
}

export function describeLiveActivity(activity: LiveActivity): string {
  const parts: string[] = [];
  if (activity.streamOutputs > 0) parts.push(activity.streamOutputs === 1 ? 'a live stream' : `${activity.streamOutputs} live streams`);
  if (activity.recordings > 0) parts.push(activity.recordings === 1 ? 'a recording' : `${activity.recordings} recordings`);
  if (activity.ndiSending) parts.push('an NDI output');
  return parts.length > 2 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : parts.join(' and ');
}

export function buildLiveQuitPrompt(activity: LiveActivity, action: LiveStopAction = 'quit'): LiveQuitPrompt {
  const description = describeLiveActivity(activity);
  const ending = activity.recordings > 0 ? ' Recordings will be finalized.' : '';
  return {
    type: 'warning',
    message: `Stop ${description} and ${action}?`,
    detail: `${action === 'quit' ? 'Quitting' : 'Reloading'} ends ${plural(activity.streamOutputs + activity.recordings + (activity.ndiSending ? 1 : 0), 'it', 'them')} immediately.${ending}`,
    buttons: [`Stop and ${action}`, 'Cancel'],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
  };
}

/** True when the dialog response chose to stop and quit. Anything else cancels. */
export function isStopAndQuit(response: number): boolean {
  return response === STOP_AND_QUIT_INDEX;
}

export type ShowMessageBox = (options: LiveQuitPrompt) => Promise<{ response: number }>;

/** Resolves true when quitting or reloading may proceed (not live, or the operator confirmed). */
export async function confirmLiveQuit(activity: LiveActivity, showMessageBox: ShowMessageBox, action: LiveStopAction = 'quit'): Promise<boolean> {
  if (!isLive(activity)) return true;
  try {
    const { response } = await showMessageBox(buildLiveQuitPrompt(activity, action));
    return isStopAndQuit(response);
  } catch {
    // If the dialog cannot be shown, err on the side of keeping the broadcast alive.
    return false;
  }
}
