// The Trigger event contract (issue #219, wave W8). `slide-context.tsx`
// dispatches this event to fire a Trigger without importing the automation
// feature directly, and the automation provider listens for it. The
// `window.dispatchEvent` bridge function itself stays in
// apps/cast/renderer/utils/automation-events.ts since packages must
// not touch `window`.
import type { Id } from '@lumacast/kernel';
import type { TriggerType } from './model';

export const AUTOMATION_TRIGGER_EVENT = 'lumacast:automation-trigger';
export const AUTOMATION_LIVE_SLIDE_EVENT = 'lumacast:automation-live-slide';

/** Sent before arming the incoming output so Exit cleanup precedes the new slide. */
export interface AutomationLiveSlideEventDetail {
  slideId: Id | null;
}

export interface AutomationTriggerEventDetail {
  triggerType: TriggerType;
  sourceId: Id | null;
  /** Set when a trigger has settings of its own: whoever checked them says which binding they belong to. */
  bindingId?: Id;
}
