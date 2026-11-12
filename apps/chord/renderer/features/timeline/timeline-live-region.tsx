import { useTimelineAnnouncement } from './announcer';

export function TimelineLiveRegion() {
  const { message, count } = useTimelineAnnouncement();
  return (
    <div role="status" aria-live="polite" aria-atomic="true" className="sr-only" data-ui-region="timeline-live-region">
      {/* Alternating a zero-width mark makes an identical repeat a text change. */}
      {message ? `${message}${count % 2 === 0 ? '​' : ''}` : ''}
    </div>
  );
}
