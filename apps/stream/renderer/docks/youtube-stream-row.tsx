import { useState } from 'react';
import { Check } from 'lucide-react';
import { Label, ListRow } from '@lumacast/ui';
import type { YouTubeBroadcast } from '../../shared/desktop-api';

export interface YouTubeStreamRowProps {
  stream: YouTubeBroadcast;
  selected?: boolean;
  disabled?: boolean;
  onSelect(stream: YouTubeBroadcast): void;
}

function formatScheduledStart(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'Time not set';
  const scheduledDay = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short' }).format(date);
  const scheduledTime = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(date);
  return `${scheduledDay} · ${scheduledTime}`;
}

/** A selectable row for a scheduled YouTube broadcast. */
export function YouTubeStreamRow({ stream, selected = false, disabled = false, onSelect }: YouTubeStreamRowProps) {
  const [failedThumbnail, setFailedThumbnail] = useState<string | null>(null);
  const scheduledStart = formatScheduledStart(stream.scheduledStartTime);
  const thumbnailKey = JSON.stringify([stream.id, stream.thumbnailUrl]);
  const thumbnailAvailable = Boolean(stream.thumbnailUrl) && failedThumbnail !== thumbnailKey;

  return (
    <ListRow as="button" selected={selected} disabled={disabled} className="min-h-[49px]" onClick={() => onSelect(stream)}>
      <ListRow.Leading>
        <span className="youtube-stream-row__thumbnail grid h-[45px] w-20 shrink-0 place-items-center overflow-hidden rounded-hairline bg-tertiary" aria-hidden="true">
          {thumbnailAvailable && (
            <img
              key={stream.thumbnailUrl}
              className="size-full object-cover"
              src={stream.thumbnailUrl}
              alt=""
              draggable={false}
              onError={() => setFailedThumbnail(thumbnailKey)}
            />
          )}
        </span>
      </ListRow.Leading>
      <ListRow.Content className="py-1">
        <Label.xs tone="primary" weight={selected ? 'strong' : 'regular'}>{stream.title}</Label.xs>
        <Label.xs tone="muted" className="w-full">{scheduledStart}</Label.xs>
      </ListRow.Content>
      {selected && <ListRow.Trailing><Check className="youtube-stream-row__check text-brand" size={14} aria-hidden="true" /></ListRow.Trailing>}
    </ListRow>
  );
}
