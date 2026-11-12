// A one-message live region for timeline edits that have no other visible or
// audible result for a screen-reader user (a one-frame nudge, a refused
// trim). `announceTimeline` stores the text; `<TimelineLiveRegion />` renders
// it. The counter makes a repeated message (two identical nudges) re-announce.
import { create } from 'zustand';

interface Announcement {
  message: string;
  count: number;
}

export const useTimelineAnnouncement = create<Announcement>(() => ({ message: '', count: 0 }));

export function announceTimeline(message: string): void {
  useTimelineAnnouncement.setState((state) => ({ message, count: state.count + 1 }));
}
